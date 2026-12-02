import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselineText = readFileSync(new URL("./legacy-stack-baseline.json", import.meta.url), "utf8");
const baseline = JSON.parse(baselineText);
const filename = context => path.relative(root, context.filename.replace(/\\/g, "/")).split(path.sep).join("/");
const staticString = node => node?.type === "Literal" && typeof node.value === "string"
  ? node.value : node?.type === "TemplateLiteral" && node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined;
const meta = message => ({ type: "problem", schema: [], messages: { forbidden: message } });
const pagesApi = new Set(baseline.pagesApi);
const noNewPagesApi = {
  meta: meta("Do not add new Pages Router API files under src/pages/api/. Create an App Router handler at src/app/api/<route>/route.ts instead."),
  create(context) {
    const file = filename(context);
    return file.startsWith("src/pages/api/") && !pagesApi.has(file)
      ? { Program(node) { context.report({ node, messageId: "forbidden" }); } } : {};
  },
};

function noNewImports(dependency, message) {
  const allowed = new Set(baseline[dependency]);
  return {
    meta: meta(message),
    create(context) {
      const file = filename(context);
      if (!file.startsWith("src/") || allowed.has(file)) return {};
      function check(node, source) {
        const value = staticString(source);
        if (value === dependency || value?.startsWith(`${dependency}/`)) context.report({ node, messageId: "forbidden" });
      }
      return {
        ImportDeclaration(node) { check(node, node.source); },
        ExportNamedDeclaration(node) { check(node, node.source); },
        ExportAllDeclaration(node) { check(node, node.source); },
        ImportExpression(node) { check(node, node.source); },
        CallExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "require") check(node, node.arguments[0]);
        },
      };
    },
  };
}

const methods = new Set(["log", "warn", "error", "info", "debug"]);
const noTaintedConsoleFormat = {
  meta: meta("Pass a constant string as the first argument to console.{{method}} and pass dynamic values as a structured object second argument (prevents CodeQL js/tainted-format-string)."),
  create(context) {
    const file = filename(context);
    if (!/^src\/(?:app|pages)\/api\//.test(file)) return {};
    const reports = [];
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier" || callee.object.name !== "console") return;
        const method = callee.computed ? staticString(callee.property) : callee.property.name;
        if (!methods.has(method) || !node.arguments.length || staticString(node.arguments[0]) !== undefined) return;
        for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
          if (scope.set.get("console")?.defs.length) return;
        }
        reports.push({ node, messageId: "forbidden", data: { method } });
      },
      "Program:exit"() {
        for (const report of reports.sort((a, b) => a.node.range[0] - b.node.range[0]).slice(baseline.taintedConsole[file] ?? 0)) context.report(report);
      },
    };
  },
};

export const legacyStackGatesPlugin = {
  meta: {
    name: "legacy-stack",
    version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).update(baselineText).digest("hex"),
  },
  rules: {
    "no-new-pages-api": noNewPagesApi,
    "no-new-axios-imports": noNewImports("axios", "Do not add new axios imports. Use native fetch or @/lib/api/typedClient instead."),
    "no-new-nookies-imports": noNewImports("nookies", "Do not add new nookies imports. Use cookies() from next/headers on the server or document.cookie helpers instead."),
    "no-tainted-console-format": noTaintedConsoleFormat,
  },
};

export const legacyStackGatesLintConfig = {
  files: ["src/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
  ignores: ["**/*.generated.ts"],
  plugins: { "legacy-stack": legacyStackGatesPlugin },
  rules: Object.fromEntries(Object.keys(legacyStackGatesPlugin.rules).map(name => [`legacy-stack/${name}`, "error"])),
};

export default legacyStackGatesLintConfig;
