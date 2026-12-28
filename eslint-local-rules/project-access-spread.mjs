import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import parser from "@typescript-eslint/parser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ACCESS_HELPERS = new Set(["getProjectWhere", "getProjectListingWhere", "projectContentAccessWhere", "taskWriteAccessWhere", "savedViewBoardAccessWhere"]);
const FILTER_KEYS = new Set(["OR", "AND"]);
const FIX = "Use withProjectAccess(access, extra) from @/utils/controllers/projects/getAllIncludes, which keeps both filters (HTPR-11134).";

const nameOf = (node) => node?.type === "Identifier" ? node.name : node?.type === "Literal" ? String(node.value) : undefined;
const calleeName = (callee) => callee.type === "MemberExpression" ? nameOf(callee.property) : nameOf(callee);

function constantValue(identifier, sourceCode) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (!variable) continue;
    const [definition] = variable.defs;
    const constant = definition?.type === "Variable" && definition.parent.kind === "const" && definition.node.id.type === "Identifier";
    return constant ? definition.node.init : null;
  }
  return null;
}

function possibleValues(node, sourceCode) {
  if (!node) return [];
  const resolve = (...nodes) => nodes.flatMap((child) => possibleValues(child, sourceCode));
  switch (node.type) {
    case "ConditionalExpression": return resolve(node.consequent, node.alternate);
    case "LogicalExpression": return resolve(node.left, node.right);
    case "AwaitExpression": return resolve(node.argument);
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression": return resolve(node.expression);
    case "Identifier": return resolve(constantValue(node, sourceCode));
    default: return [node];
  }
}

const composeAccess = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      erasedFilter: `An OR or AND beside a spread project access filter can replace it and drop the tenant or agent check. ${FIX}`,
      spreadAccess: `A spread project access filter is lost as soon as someone adds an OR or AND beside it. ${FIX}`,
    },
  },
  create(context) {
    const { sourceCode } = context;
    const holdsAccess = (node) => possibleValues(node, sourceCode).some((value) =>
      value.type === "CallExpression" ? ACCESS_HELPERS.has(calleeName(value.callee))
        : value.type === "ObjectExpression" && value.properties.some((property) => property.type === "SpreadElement" && holdsAccess(property.argument)));
    const setsFilter = (property) => property.type === "SpreadElement"
      ? possibleValues(property.argument, sourceCode).some((value) => value.type === "ObjectExpression" && value.properties.some(setsFilter))
      : FILTER_KEYS.has(nameOf(property.key));
    return {
      ObjectExpression(node) {
        const access = node.properties.filter((property) => property.type === "SpreadElement" && holdsAccess(property.argument));
        if (!access.length) return;
        const erased = access.length > 1 || node.properties.some((property) => !access.includes(property) && setsFilter(property));
        context.report({ node: access[0], messageId: erased ? "erasedFilter" : "spreadAccess" });
      },
    };
  },
};

export const projectAccessSpreadLintConfig = {
  files: ["src/**/*.{ts,tsx}"],
  plugins: {
    "hypertask-project-access": {
      meta: { name: "hypertask-project-access", version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex") },
      rules: { "compose-access": composeAccess },
    },
  },
  rules: { "hypertask-project-access/compose-access": "error" },
};

export const projectAccessSpreadEditorConfig = {
  ...projectAccessSpreadLintConfig,
  rules: { "hypertask-project-access/compose-access": "warn" },
};

export function projectAccessSpreadFindings(source, file) {
  return new Linter({ cwd: root }).verify(
    source,
    [{ files: ["**/*.{ts,tsx}"], languageOptions: { parser } }, projectAccessSpreadLintConfig],
    { filename: path.resolve(root, file), allowInlineConfig: false },
  );
}

export function newProjectAccessSpreadFindings(baseSource, headSource, file) {
  const allowed = Map.groupBy(
    baseSource === null ? [] : projectAccessSpreadFindings(baseSource, file).filter((finding) => !finding.fatal),
    (finding) => finding.messageId,
  );
  const baseLines = new Set(baseSource?.split("\n").map((line) => line.trim()));
  const headLines = headSource.split("\n");
  const current = Map.groupBy(projectAccessSpreadFindings(headSource, file), (finding) => finding.messageId);
  return [...current].flatMap(([messageId, findings]) => {
    if (findings.length <= (allowed.get(messageId)?.length ?? 0)) return [];
    const onNewLines = findings.filter((finding) => !baseLines.has(headLines[finding.line - 1]?.trim()));
    return onNewLines.length ? onNewLines : findings;
  });
}
