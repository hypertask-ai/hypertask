import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import parser from "@typescript-eslint/parser";

const HELPER = "tests/helpers/flags.ts (stubFlags)";
const keyName = (node) => node.computed ? node.key.value : node.key.name ?? node.key.value;
const mockCall = (node) =>
  node?.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  ["vi", "jest"].includes(node.callee.object?.name) &&
  (node.callee.computed ? node.callee.property.value : node.callee.property.name) === "mock" &&
  ["@/lib/flags", "@/lib/flags/definitions"].includes(node.arguments[0]?.value);

const handMadeList = {
  meta: {
    type: "problem",
    schema: [],
    messages: { handMade: `Use ${HELPER} instead of a hand-made flag list. A new flag then needs no test edit, and a renamed key fails loudly.` },
  },
  create(context) {
    return {
      Property(node) {
        if (keyName(node) !== "FEATURE_FLAG_DEFINITIONS" || node.value.type !== "ArrayExpression") return;
        if (node.value.elements.some((element) => element?.type === "ObjectExpression")) context.report({ node, messageId: "handMade" });
      },
    };
  },
};

const flagModuleMock = {
  meta: {
    type: "problem",
    schema: [],
    messages: { mock: `Use ${HELPER} instead of mocking src/lib/flags by hand.` },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (mockCall(node)) context.report({ node, messageId: "mock" });
      },
    };
  },
};

const UNKEYED_MESSAGE = "use stubFlags({<key>: ...}) from tests/helpers/flags; a retired key then fails loudly";

export function unkeyedFlagStubFindings(source, file) {
  let parsed;
  try {
    parsed = parser.parseForESLint(source, { filePath: file, loc: true, range: true, tokens: true });
  } catch (error) {
    return [{ fatal: true, line: error.lineNumber ?? 1, message: error.message }];
  }
  const findings = [];
  function visit(node) {
    if (node.type === "Property" && keyName(node) === "isFeatureEnabled") {
      const fn = node.value;
      if (["ArrowFunctionExpression", "FunctionExpression"].includes(fn.type) && fn.async && fn.params.length === 0) {
        const tokens = parsed.ast.tokens.filter((token) => token.range[0] >= fn.range[0] && token.range[1] <= fn.range[1]);
        findings.push({
          line: node.loc.start.line,
          message: UNKEYED_MESSAGE,
          signature: JSON.stringify(tokens.map(({ type, value }) => [type, value])),
        });
      }
    }
    for (const key of parsed.visitorKeys[node.type] ?? []) {
      const child = node[key];
      if (Array.isArray(child)) child.filter(Boolean).forEach(visit);
      else if (child) visit(child);
    }
  }
  visit(parsed.ast);
  return findings;
}

export function newUnkeyedFlagStubFindings(baseSource, headSource, file) {
  const remaining = new Map();
  if (baseSource !== null) {
    for (const finding of unkeyedFlagStubFindings(baseSource, file).filter((item) => !item.fatal)) {
      remaining.set(finding.signature, (remaining.get(finding.signature) ?? 0) + 1);
    }
  }
  return unkeyedFlagStubFindings(headSource, file).filter((finding) => {
    const count = remaining.get(finding.signature) ?? 0;
    if (finding.fatal || count === 0) return true;
    remaining.set(finding.signature, count - 1);
    return false;
  });
}

export const flagStubsLintConfig = {
  files: ["tests/**/*.{js,cjs,mjs,ts,tsx}"],
  ignores: ["tests/helpers/flags.ts"],
  plugins: { "hypertask-flags": {
    meta: { name: "hypertask-flags", version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex") },
    rules: { "no-hand-made-flag-list": handMadeList, "no-flag-module-mock": flagModuleMock },
  } },
  rules: { "hypertask-flags/no-hand-made-flag-list": "error", "hypertask-flags/no-flag-module-mock": "error" },
};
