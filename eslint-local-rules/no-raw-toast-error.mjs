import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import parser from "@typescript-eslint/parser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HELPER_FILE = "src/lib/errors/userError.ts";
const RULE_ID = "hypertask-errors/no-raw-toast-error";
const propertyName = (node) => node.computed ? node.property.type === "Literal" ? node.property.value : undefined : node.property.name;

export const noRawToastErrorRule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      rawToastError: "Raw toast.error hides failures from tracking. Call notifyError(error, { action, fallback }) from @/lib/errors/userError instead.",
    },
  },
  create(context) {
    function toastImport(node) {
      if (node.type !== "Identifier") return undefined;
      for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(node.name);
        if (!variable) continue;
        return variable.defs.find((definition) => definition.type === "ImportBinding" && definition.parent.source.value === "react-hot-toast")?.node;
      }
      return undefined;
    }

    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression" || propertyName(callee) !== "error") return;
        const receiver = callee.object;
        const imported = toastImport(receiver);
        const direct = receiver.type === "Identifier" && (receiver.name === "toast" ||
          imported?.type === "ImportDefaultSpecifier" ||
          (imported?.type === "ImportSpecifier" && ["toast", "default"].includes(imported.imported.name ?? imported.imported.value)));
        const namespace = receiver.type === "MemberExpression" && ["default", "toast"].includes(propertyName(receiver)) &&
          toastImport(receiver.object)?.type === "ImportNamespaceSpecifier";
        if (direct || namespace) context.report({ node, messageId: "rawToastError" });
      },
    };
  },
};

export const noRawToastErrorLintConfig = {
  files: ["src/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
  ignores: [HELPER_FILE],
  plugins: {
    "hypertask-errors": {
      meta: {
        name: "hypertask-errors",
        version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex"),
      },
      rules: { "no-raw-toast-error": noRawToastErrorRule },
    },
  },
  rules: { [RULE_ID]: "warn" },
};

export function newRawToastErrorFindings(baseSource, headSource, file) {
  if (file === HELPER_FILE) return [];
  const findings = (source) => new Linter({ cwd: root })
    .verify(source, [{ files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"], languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } } }, noRawToastErrorLintConfig], {
      filename: path.resolve(root, file),
      allowInlineConfig: false,
    })
    .filter((message) => message.fatal || message.ruleId === RULE_ID);
  const baseFindings = baseSource === null ? [] : findings(baseSource).filter((message) => !message.fatal);
  const headFindings = findings(headSource);
  if (headFindings.some((message) => message.fatal)) return headFindings;
  const extra = headFindings.length - baseFindings.length;
  if (extra <= 0) return [];
  const baseLines = (baseSource ?? "").split("\n");
  const headLines = headSource.split("\n");
  const baseline = new Map();
  for (const finding of baseFindings) {
    const line = baseLines[finding.line - 1]?.trim() ?? "";
    baseline.set(line, (baseline.get(line) ?? 0) + 1);
  }
  const added = [];
  const familiar = [];
  for (const finding of headFindings) {
    const line = headLines[finding.line - 1]?.trim() ?? "";
    const remaining = baseline.get(line) ?? 0;
    if (remaining > 0) {
      baseline.set(line, remaining - 1);
      familiar.push(finding);
    } else {
      added.push(finding);
    }
  }
  return [...added, ...familiar.sort((a, b) => a.line - b.line)]
    .slice(0, extra)
    .sort((a, b) => a.line - b.line);
}
