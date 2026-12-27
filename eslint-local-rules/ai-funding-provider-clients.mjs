import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselineText = readFileSync(new URL("./ai-funding-provider-clients-baseline.json", import.meta.url), "utf8");
const baseline = JSON.parse(baselineText);

const FUNDING_MODULE_PATH = "src/app/api/ai/_lib/aiFunding.ts";
const PROVIDER_CLIENT_FACTORIES = new Set([
  "createGateway",
  "createAnthropic",
  "createOpenAI",
  "createOpenRouter",
]);
const PROVIDER_HOST =
  /(?:openrouter\.ai(?!\/keys\b)|api\.anthropic\.com|api\.openai\.com|ai-gateway\.vercel\.sh)/i;
const PROVIDER_KEYS = new Set([
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
]);

function normalizePath(filename) {
  return String(filename ?? "").replace(/\\/g, "/");
}

function isFundingModule(filename) {
  const normalized = normalizePath(filename);
  return (
    normalized === FUNDING_MODULE_PATH ||
    normalized.endsWith(`/${FUNDING_MODULE_PATH}`)
  );
}

function allowanceFor(filename) {
  const relative = normalizePath(path.relative(root, normalizePath(filename)));
  return Object.hasOwn(baseline, relative) ? baseline[relative] : 0;
}

const noDirectProviderClients = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Create AI SDK provider clients, call AI provider hosts and read AI provider keys only inside src/app/api/ai/_lib/aiFunding.ts",
    },
    schema: [],
    messages: {
      forbiddenClient:
        "Do not import or call {{name}} outside src/app/api/ai/_lib/aiFunding.ts. Use the funding module (src/app/api/ai/_lib/aiFunding.ts) so every AI call has a payer and is metered.",
      forbiddenHost:
        "Do not call {{name}} outside src/app/api/ai/_lib/aiFunding.ts. A raw provider request spends money without a payer, an allowance check or a usage record. Go through the funding module (src/app/api/ai/_lib/aiFunding.ts).",
      forbiddenKey:
        "Do not read {{name}} outside src/app/api/ai/_lib/aiFunding.ts. Get the credential from the funding module (src/app/api/ai/_lib/aiFunding.ts) so the call has a payer and is metered.",
    },
  },
  create(context) {
    if (isFundingModule(context.filename)) return {};
    const rawAccess = [];
    const checkKey = (node, name) => {
      if (PROVIDER_KEYS.has(name)) rawAccess.push({ node, messageId: "forbiddenKey", data: { name } });
    };
    const checkText = (node, text) => {
      const host = PROVIDER_HOST.exec(text)?.[0];
      if (host) rawAccess.push({ node, messageId: "forbiddenHost", data: { name: host } });
      else checkKey(node, text);
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.cooked ?? node.value.raw);
      },
      MemberExpression(node) {
        if (!node.computed) checkKey(node, node.property.name);
      },
      "ObjectPattern > Property"(node) {
        if (!node.computed && node.key.type === "Identifier") checkKey(node, node.key.name);
      },
      "Program:exit"() {
        rawAccess
          .sort((a, b) => a.node.range[0] - b.node.range[0])
          .slice(allowanceFor(context.filename))
          .forEach((report) => context.report(report));
      },
      ImportSpecifier(node) {
        const imported =
          node.imported?.type === "Identifier" ? node.imported.name : "";
        if (!PROVIDER_CLIENT_FACTORIES.has(imported)) return;
        context.report({
          node,
          messageId: "forbiddenClient",
          data: { name: imported },
        });
      },
      CallExpression(node) {
        let name = "";
        if (node.callee.type === "Identifier") {
          name = node.callee.name;
        } else if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier"
        ) {
          name = node.callee.property.name;
        }
        if (!PROVIDER_CLIENT_FACTORIES.has(name)) return;
        context.report({
          node,
          messageId: "forbiddenClient",
          data: { name },
        });
      },
    };
  },
};

export const aiFundingProviderClientsPlugin = {
  meta: {
    name: "hypertask-ai-funding",
    version: createHash("sha256")
      .update(readFileSync(new URL(import.meta.url)))
      .update(baselineText)
      .digest("hex"),
  },
  rules: {
    "no-direct-provider-clients": noDirectProviderClients,
  },
};

export const aiFundingProviderClientsLintConfig = {
  files: ["src/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
  ignores: ["**/*.generated.ts"],
  plugins: { "ai-funding": aiFundingProviderClientsPlugin },
  rules: {
    "ai-funding/no-direct-provider-clients": "error",
  },
};

export default aiFundingProviderClientsLintConfig;
