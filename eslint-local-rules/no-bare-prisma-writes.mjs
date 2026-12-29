import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_URL = new URL("../src/prisma/schema.prisma", import.meta.url);
const WRITE_METHODS = new Set(["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]);
const INERT_DELETES_THAT_MUST_NEVER_RUN = new Map([
  ["src/pages/api/invite/createInviteLink.ts", "invite.deleteMany"],
  ["src/pages/api/share/createShareLink.ts", "taskSharing.deleteMany"],
]);
const TRANSPARENT_WRAPPERS = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

const schemaSource = readFileSync(SCHEMA_URL, "utf8");
const modelDelegates = new Set(
  [...schemaSource.matchAll(/^model\s+(\w+)/gm)].map(([, name]) => name[0].toLowerCase() + name.slice(1)),
);

function unwrap(node) {
  return TRANSPARENT_WRAPPERS.has(node.type) ? unwrap(node.expression) : node;
}

function propertyName(member) {
  if (!member.computed) return member.property.name;
  return member.property.type === "Literal" ? member.property.value : undefined;
}

function discardedExpressions(expression) {
  const node = unwrap(expression);
  if (node.type === "UnaryExpression" && node.operator === "void") return discardedExpressions(node.argument);
  if (node.type === "LogicalExpression") return discardedExpressions(node.right);
  if (node.type === "ConditionalExpression") {
    return [node.consequent, node.alternate].flatMap(discardedExpressions);
  }
  if (node.type === "SequenceExpression") return node.expressions.flatMap(discardedExpressions);
  return [node];
}

function prismaWrite(node) {
  if (node.type !== "CallExpression") return null;
  const callee = unwrap(node.callee);
  if (callee.type !== "MemberExpression") return null;
  const delegate = unwrap(callee.object);
  if (delegate.type !== "MemberExpression") return null;
  const method = propertyName(callee);
  const model = propertyName(delegate);
  return WRITE_METHODS.has(method) && modelDelegates.has(model) ? { node, call: `${model}.${method}` } : null;
}

export function barePrismaWrites(statement) {
  return discardedExpressions(statement.expression).map(prismaWrite).filter(Boolean);
}

export const noBarePrismaWritesRule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      bareWrite:
        "{{call}} never runs: a Prisma query starts only when it is awaited, returned or chained. Decide whether this write should happen at all. If it should, await it; if not, delete it (HTPR-11121).",
    },
  },
  create(context) {
    const filename = path.relative(root, context.filename).split(path.sep).join("/");
    const inertDelete = INERT_DELETES_THAT_MUST_NEVER_RUN.get(filename);
    return {
      ExpressionStatement(statement) {
        for (const { node, call } of barePrismaWrites(statement)) {
          if (call !== inertDelete) context.report({ node, messageId: "bareWrite", data: { call } });
        }
      },
    };
  },
};

export const noBarePrismaWritesLintConfig = {
  files: ["src/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
  plugins: {
    "hypertask-prisma": {
      meta: {
        name: "hypertask-prisma",
        version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).update(schemaSource).digest("hex"),
      },
      rules: { "no-bare-prisma-writes": noBarePrismaWritesRule },
    },
  },
  rules: { "hypertask-prisma/no-bare-prisma-writes": "error" },
};
