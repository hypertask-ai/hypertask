import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import parser from "@typescript-eslint/parser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELPER = "guardedWrite from @/lib/db/guardedWrite";
const HELPER_FILE = "src/lib/db/guardedWrite.ts";
const GUARD_NAME = /^(is|can|has|assert|ensure|require|check|allow|verify)(?=[A-Z])\w*(Admin|Owner|Member|Membership|Access|Permission|Role|Delegation|Join|Visible)\w*$/;
const TRANSACTION_OPENERS = new Set(["$transaction", "guardedWrite"]);

const MESSAGES = {
  guardOutsideSave:
    "{{guard}} checks access outside the save it protects, so a change can land between the check and the write. Run it inside {{helper}} and hand it the transaction client, as updateOwnedAgentBoards does with allowAgentSelfJoin (HTPR-9843).",
  guardDefaultsToGlobal:
    "{{guard}} falls back to the global prisma client when a caller leaves out the transaction client, so the check silently runs outside the save. Make the client a required parameter and call the guard inside {{helper}} (HTPR-9843).",
  globalClientInSave:
    "prisma.{{model}} runs outside this transaction, so it cannot see the transaction's rows or locks. Read through the transaction client, or move the check into {{helper}} (HTPR-9843).",
  guardBrandCast:
    "Only {{helper}} may cast to GuardClient. Call guardedWrite so the guard runs on the transaction client (HTPR-9843).",
  seatWriteOutsideLedger:
    "A Stripe seat quantity write must go through settleSeatBillingWrite in src/lib/syncSeatBilling.ts, which records it in the seat-billing ledger under the lease before Stripe answers (HTPR-9465, HTPR-9843).",
};

const nameOf = (node) => node?.type === "Identifier" ? node.name : node?.type === "Literal" ? String(node.value) : undefined;
const calleeName = (callee) => callee?.type === "MemberExpression" ? nameOf(callee.property) : nameOf(callee);
const isFunction = (node) => ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(node?.type);
const relativeFile = (context) => path.relative(root, context.filename).split(path.sep).join("/");

function functionsAround(node) {
  const functions = [];
  for (let current = node.parent; current; current = current.parent) if (isFunction(current)) functions.push(current);
  return functions;
}

function functionName(fn) {
  if (fn.type === "FunctionDeclaration") return fn.id?.name;
  const parent = fn.parent;
  if (parent?.type === "VariableDeclarator") return nameOf(parent.id);
  return parent?.type === "Property" || parent?.type === "MethodDefinition" ? nameOf(parent.key) : undefined;
}

function opensSave(fn) {
  const call = fn.parent;
  if (call?.type === "CallExpression" && call.arguments.includes(fn) && TRANSACTION_OPENERS.has(calleeName(call.callee))) return true;
  return fn.params.some((param) => nameOf(param.typeAnnotation?.typeAnnotation?.typeName) === "GuardClient");
}

const paramNames = (fn) => new Set(fn.params.filter((param) => param.type === "Identifier").map((param) => param.name));

function mentions(node, names) {
  if (!node || typeof node !== "object") return false;
  if (node.type === "Identifier") return names.has(node.name);
  if (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") return false;
  return Object.entries(node).some(([key, value]) =>
    key !== "parent" && (Array.isArray(value) ? value.some((item) => mentions(item, names)) : mentions(value, names)));
}

const handsGlobalClient = (call, state) => call.arguments.some((argument) => mentions(argument, state.globalClients));

function guardRunsOutsideSave(node, state) {
  if (handsGlobalClient(node, state)) return true;
  const functions = functionsAround(node);
  const save = functions.find(opensSave);
  if (save) return !node.arguments.some((argument) => mentions(argument, paramNames(save)));
  const owner = functions[0];
  return owner !== undefined && state.calls.some((call) =>
    call.range[0] > node.range[1] &&
    functionsAround(call)[0] === owner &&
    (TRANSACTION_OPENERS.has(calleeName(call.callee)) || handsGlobalClient(call, state)));
}

function collectedRule(messageIds, collect) {
  return {
    meta: { type: "problem", schema: [], messages: Object.fromEntries(messageIds.map((id) => [id, MESSAGES[id]])) },
    create(context) {
      const found = [];
      const state = { globalClients: new Set(), calls: [] };
      const visitors = collect(found);
      return {
        ...visitors,
        ImportDeclaration(node) {
          if (node.source.value !== "@/lib/prisma") return;
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportDefaultSpecifier" || nameOf(specifier.imported) === "default") state.globalClients.add(specifier.local.name);
          }
        },
        CallExpression(node) {
          state.calls.push(node);
          visitors.CallExpression?.(node);
        },
        "Program:exit"() {
          const reports = found
            .map((entry) => typeof entry === "function" ? entry(state) : entry)
            .filter(Boolean)
            .sort((a, b) => a.node.range[0] - b.node.range[0]);
          for (const report of reports) {
            context.report({ messageId: messageIds[0], ...report, data: { helper: HELPER, ...report.data } });
          }
        },
      };
    },
  };
}

const guardOutsideSave = collectedRule(["guardOutsideSave", "guardDefaultsToGlobal"], (found) => {
  const clientDefaults = (fn) => {
    const guard = functionName(fn);
    if (!guard || !GUARD_NAME.test(guard)) return;
    for (const param of fn.params.filter((item) => item.type === "AssignmentPattern")) {
      found.push((state) => mentions(param.right, state.globalClients)
        ? { node: param, messageId: "guardDefaultsToGlobal", data: { guard } }
        : undefined);
    }
  };
  return {
    FunctionDeclaration: clientDefaults,
    FunctionExpression: clientDefaults,
    ArrowFunctionExpression: clientDefaults,
    CallExpression(node) {
      const guard = calleeName(node.callee);
      if (!guard || !GUARD_NAME.test(guard)) return;
      found.push((state) => guardRunsOutsideSave(node, state) ? { node, data: { guard } } : undefined);
    },
  };
});

const globalClientInSave = collectedRule(["globalClientInSave"], (found) => ({
  MemberExpression(node) {
    const call = node.parent?.parent;
    if (node.parent?.type !== "MemberExpression" || node.parent.object !== node || node.object.type !== "Identifier") return;
    if (call?.type !== "CallExpression" || call.callee !== node.parent) return;
    const model = nameOf(node.property);
    if (!model || model.startsWith("$")) return;
    found.push((state) => state.globalClients.has(node.object.name) && functionsAround(node).some(opensSave)
      ? { node: call, data: { model } }
      : undefined);
  },
}));

const seatWriteOutsideLedger = collectedRule(["seatWriteOutsideLedger"], (found) => ({
  CallExpression(node) {
    const insideFunction = (name) => functionsAround(node).some((fn) => functionName(fn) === name);
    const name = calleeName(node.callee);
    if (name === "updateSubscriptionItem" && !insideFunction("settleSeatBillingWrite")) found.push({ node });
    if (name === "update" && nameOf(node.callee.object?.property) === "subscriptionItems" && !insideFunction("updateSubscriptionItem")) found.push({ node });
  },
}));

const guardBrandCast = {
  meta: { type: "problem", schema: [], messages: { guardBrandCast: MESSAGES.guardBrandCast } },
  create(context) {
    if (relativeFile(context) === HELPER_FILE) return {};
    return {
      TSTypeReference(node) {
        if (nameOf(node.typeName) !== "GuardClient") return;
        if (node.parent?.type === "TSAsExpression" || node.parent?.type === "TSTypeAssertion") {
          context.report({ node: node.parent, messageId: "guardBrandCast", data: { helper: HELPER } });
        }
      },
    };
  },
};

export const guardedWritesLintConfig = {
  files: ["src/**/*.{ts,tsx}"],
  plugins: {
    "hypertask-guarded-write": {
      meta: {
        name: "hypertask-guarded-write",
        version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex"),
      },
      rules: {
        "guard-inside-save": guardOutsideSave,
        "transaction-client-in-save": globalClientInSave,
        "no-guard-client-cast": guardBrandCast,
        "seat-write-through-ledger": seatWriteOutsideLedger,
      },
    },
  },
  rules: {
    "hypertask-guarded-write/guard-inside-save": "error",
    "hypertask-guarded-write/transaction-client-in-save": "error",
    "hypertask-guarded-write/no-guard-client-cast": "error",
    "hypertask-guarded-write/seat-write-through-ledger": "error",
  },
};

export const guardedWritesEditorConfig = {
  ...guardedWritesLintConfig,
  rules: {
    ...guardedWritesLintConfig.rules,
    "hypertask-guarded-write/guard-inside-save": "warn",
    "hypertask-guarded-write/transaction-client-in-save": "warn",
    "hypertask-guarded-write/seat-write-through-ledger": "warn",
  },
};

export function guardedWriteFindings(source, file) {
  return new Linter({ cwd: root })
    .verify(source, [{ files: ["**/*.{ts,tsx}"], languageOptions: { parser } }, guardedWritesLintConfig], {
      filename: path.resolve(root, file),
      allowInlineConfig: false,
    })
    .filter((message) => message.fatal || message.ruleId?.startsWith("hypertask-guarded-write/"));
}

export function newGuardedWriteFindings(baseSource, headSource, file) {
  const kind = (finding) => `${finding.ruleId}\0${finding.message}`;
  const textOf = (source) => {
    const lines = source.split("\n");
    return (finding) => lines[finding.line - 1]?.trim();
  };
  const before = new Map();
  if (baseSource !== null) {
    const baseText = textOf(baseSource);
    for (const finding of guardedWriteFindings(baseSource, file).filter((item) => !item.fatal)) {
      const entry = before.get(kind(finding)) ?? { count: 0, texts: new Set() };
      entry.count++;
      entry.texts.add(baseText(finding));
      before.set(kind(finding), entry);
    }
  }
  const headText = textOf(headSource);
  const after = Map.groupBy(guardedWriteFindings(headSource, file), kind);
  return [...after.entries()].flatMap(([key, findings]) => {
    const known = before.get(key) ?? { count: 0, texts: new Set() };
    const extra = findings.length - known.count;
    if (extra <= 0) return [];
    const familiar = (finding) => known.texts.has(headText(finding)) ? 1 : 0;
    return findings.toSorted((a, b) => familiar(a) - familiar(b) || a.line - b.line).slice(0, extra);
  }).sort((a, b) => a.line - b.line);
}
