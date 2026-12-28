import { defineConfig } from "eslint/config";
import { fixupConfigRules } from "@eslint/compat";
import tsParser from "@typescript-eslint/parser";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import { styleGuideLintConfig } from "./eslint-local-rules/style-guide.mjs";
import { uiPatternsLintConfig } from "./eslint-local-rules/ui-patterns.mjs";
import { noCommentsLintConfig } from "./eslint-local-rules/no-comments.mjs";
import { aiFundingProviderClientsLintConfig } from "./eslint-local-rules/ai-funding-provider-clients.mjs";
import { legacyStackGatesLintConfig } from "./eslint-local-rules/legacy-stack-gates.mjs";
import { testHarnessLintConfig } from "./eslint-local-rules/test-harness.mjs";
import { callerRefusalsLintConfig } from "./eslint-local-rules/caller-refusals.mjs";
import { mcpRouteWrapperLintConfig } from "./eslint-local-rules/mcp-route-wrapper.mjs";
import { flagStubsLintConfig } from "./eslint-local-rules/flag-stubs.mjs";
import { softDeleteReadsLintConfig } from "./eslint-local-rules/soft-delete-reads.mjs";
import { guardedWritesEditorConfig } from "./eslint-local-rules/guarded-writes.mjs";
import { noRawToastErrorLintConfig } from "./eslint-local-rules/no-raw-toast-error.mjs";
import { noBarePrismaWritesLintConfig } from "./eslint-local-rules/no-bare-prisma-writes.mjs";
import { ticketNumberWritesLintConfig } from "./eslint-local-rules/ticket-number-writes.mjs";
import { apiBoundarySchemaLintConfig } from "./eslint-local-rules/api-boundary-schema.mjs";
import { projectAccessSpreadEditorConfig } from "./eslint-local-rules/project-access-spread.mjs";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// eslint-config-next still ships ESLint 9-era plugins (react, jsx-a11y, import)
// whose rules call context.getFilename(). ESLint 10 removed those methods.
const nextConfigs = fixupConfigRules(nextCoreWebVitals);

const oxlintConfig = JSON.parse(readFileSync(new URL("./.oxlintrc.json", import.meta.url), "utf8"));

function oxlintOwnedRules() {
  const blocks = [oxlintConfig, ...(oxlintConfig.overrides ?? [])];
  return [...new Set(blocks.flatMap((block) => Object.keys(block.rules ?? {})))]
    .map((rule) => rule.replace(/^nextjs\//, "@next/next/").replace(/^typescript\//, "@typescript-eslint/"));
}

export default defineConfig([
  {
    // Generated build artifacts (service worker, etc.) — never hand-authored, not lint targets.
    ignores: [".next/**", "public/workbox-*.js", "public/sw.js", "public/service-worker.js"],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: "off",
    },
  },
  ...nextConfigs,
  {
    // Next's bundled Babel parser has no ScopeManager#addGlobals, which
    // ESLint 10 calls during SourceCode.finalize. typescript-eslint 8.56+
    // implements that method, so use it for JS as well as TS.
    languageOptions: {
      parser: tsParser,
    },
  },
  // Existing style debt is recorded in eslint-local-rules/style-guide-suppressions.json.
  styleGuideLintConfig,
  uiPatternsLintConfig,
  noCommentsLintConfig,
  aiFundingProviderClientsLintConfig,
  legacyStackGatesLintConfig,
  testHarnessLintConfig,
  callerRefusalsLintConfig,
  mcpRouteWrapperLintConfig,
  flagStubsLintConfig,
  softDeleteReadsLintConfig,
  guardedWritesEditorConfig,
  noRawToastErrorLintConfig,
  noBarePrismaWritesLintConfig,
  ticketNumberWritesLintConfig,
  apiBoundarySchemaLintConfig,
  projectAccessSpreadEditorConfig,
  {
    // HTPR-6160: "@/lib/flags" reaches ioredis through getSessionUser, so a browser
    // component importing it breaks the production build with `Can't resolve 'tls'`.
    files: ["src/components/**/*.{ts,tsx}", "src/hooks/**/*.{ts,tsx}", "src/app/**/*.tsx"],
    // The one server-rendered page that reads a flag directly. Exempt this file,
    // not every page.tsx: a page carrying "use client" is a browser bundle too.
    ignores: [
      "src/app/admin/flags/page.tsx",
      "src/app/admin/flags/\\[key\\]/page.tsx",
      "src/app/admin/comp/page.tsx",
      // HTPR-6921: server component; gates the Marketplace links on /add-to-slack.
      "src/app/add-to-slack/page.tsx",
      // HTPR-6921: server component; gates the public Slack support page.
      "src/app/slack/support/page.tsx",
      // HTPR-7141: server component; resolves the public demo retry flag.
      "src/app/(tutorial space)/demo/page.tsx",
      // HTPR-6536: server component; gates the public /qa/login page.
      "src/app/qa/login/page.tsx",
      // HTPR-7552: server component; gates the agent-board consent form.
      "src/app/oauth/consent/page.tsx",
      // Server component; gates ticket-number detail URL resolution.
      "src/app/detail/\\[...slug\\]/page.tsx",
      "src/app/\\[...boardURL\\]/page.tsx",
      // Server root layout reads feature flags during SSR.
      "src/app/layout.tsx",
      // HTPR-9546: server component; resolves the public share footer layout flag.
      "src/app/share/page.tsx",
      "src/app/time/page.tsx",
    ],
    rules: {
      // Types are erased, so a type-only import never reaches the bundle.
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/lib/flags",
              message:
                'Import flag keys from "@/lib/flags/keys". "@/lib/flags" is server-only.',
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
  {
    plugins: { "react-hooks": nextConfigs[0].plugins["react-hooks"] },
    rules: {
      // eslint-config-next 16 pulls in eslint-plugin-react-hooks' new React
      // Compiler readiness rules, which flag hundreds of pre-existing patterns across
      // the codebase unrelated to the Next 16 / React 19 upgrade (HTPR-3958).
      // Disabled so `eslint .` stays green on this migration; keep the
      // cleanup tracked separately rather than folding it into this upgrade.
      "react-hooks/exhaustive-deps": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/globals": "off",
      "react-hooks/static-components": "off",
      "react-hooks/error-boundaries": "off",
      "@next/next/no-img-element": "off",
      "jsx-a11y/role-supports-aria-props": "off",
    },
  },
  {
    // Oxlint owns these rules (.oxlintrc.json) so the lint stage does not run them twice.
    // tests/oxlint-overlap.test.cjs fails if the two files disagree.
    files: ["**/*.{js,cjs,mjs,jsx,ts,tsx}"],
    rules: Object.fromEntries(
      oxlintOwnedRules().map((rule) => [rule, "off"]),
    ),
  },
  {
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
    plugins: { import: nextConfigs[0].plugins["import"] },
    rules: {
      "import/no-duplicates": "error",
      "no-duplicate-case": "error",
    },
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs}"],
    rules: {
      "no-redeclare": "error",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "no-redeclare": "off",
      "@typescript-eslint/no-redeclare": "error",
    },
  },
]);
