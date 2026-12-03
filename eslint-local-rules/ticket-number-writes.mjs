import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ALLOCATOR = "src/utils/controllers/tasks/getNextUniqueTaskIndex.ts";
const BOARD_READ = "src/utils/controllers/projects/getAllIncludes.ts";
const MOVE_OPERATION = "src/lib/mcp/operations/tasks/move/operation.ts";
const MANIFEST_SEED = "src/lib/mcp/boards/createBoardFromManifest.ts";

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const MESSAGES = {
  allocatorSources:
    "A ticket number is the highest number on the board, taken from the task rows, the moved-ticket aliases and the board's issuedUniqueIndex together. Missing: {{missing}}. Without all three the allocator hands out a number a moved ticket still holds (HTPR-9634, HTPR-9842).",
  unboundedAllocation:
    "Allocate in a loop that retries until project.updateMany records the number. A fixed attempt count loses a create once that many other creates on the board reserve first (HTPR-9535, HTPR-9842).",
  boardReadReservation:
    "A board read that selects uniqueIdentifier must also select issuedUniqueIndex. Without it the board payload drops the number the allocator reserved and the next create hands it out again (HTPR-9535, HTPR-9842).",
  moveNamesOldKeys:
    "Pass the moved ticket through nameMovedTicketKeys so the move response names every key it still opens (HTPR-9542, HTPR-9842).",
  manifestRecordsIssued:
    "A board seeded from a manifest must record the highest number it issued in project.issuedUniqueIndex, or the next create hands out a number a seeded ticket already holds (HTPR-9535, HTPR-9842).",
  updatePathAllocation:
    "A task update may only write uniqueIndex from getNextUniqueTaskIndex or allocatedTicketNumber. Deriving it again renumbers a ticket that already has a number (HTPR-9634, HTPR-9535, HTPR-9842).",
};

const ALLOCATOR_FUNCTIONS = new Set(["getNextUniqueTaskIndex", "allocatedTicketNumber"]);
const TASK_UPDATE_METHODS = ["update", "updateMany", "upsert"];
const TASK_CREATE_METHODS = ["create", "createMany", "createManyAndReturn"];

function propertyName(node) {
  if (!node) return undefined;
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal") return String(node.value);
  return undefined;
}

function memberName(node) {
  if (node?.type !== "MemberExpression" || node.computed) return undefined;
  return propertyName(node.property);
}

function relative(absolute) {
  return path.relative(root, absolute).split(path.sep).join("/");
}

function hasProperty(object, name) {
  return (
    object?.type === "ObjectExpression" &&
    object.properties.some(
      (property) =>
        property.type === "Property" && propertyName(property.key) === name,
    )
  );
}

function callData(call) {
  const scope = call.arguments?.[0];
  if (scope?.type !== "ObjectExpression") return undefined;
  const data = scope.properties.find(
    (property) =>
      property.type === "Property" && propertyName(property.key) === "data",
  );
  return data?.value.type === "ObjectExpression" ? data.value : undefined;
}

function taskCallData(call, methods) {
  if (call.callee?.type !== "MemberExpression") return undefined;
  if (memberName(call.callee.object) !== "task") return undefined;
  if (!methods.includes(memberName(call.callee))) return undefined;
  return callData(call);
}

function taskCreateData(call) {
  return taskCallData(call, TASK_CREATE_METHODS);
}

function allocatedValue(node) {
  if (!node) return false;
  if (node.type === "AwaitExpression") return allocatedValue(node.argument);
  if (node.type === "TSAsExpression" || node.type === "TSNonNullExpression") {
    return allocatedValue(node.expression);
  }
  if (node.type !== "CallExpression") return false;
  if (node.callee.type === "Identifier") {
    return ALLOCATOR_FUNCTIONS.has(node.callee.name);
  }
  if (node.callee.type === "MemberExpression") {
    return ALLOCATOR_FUNCTIONS.has(memberName(node.callee));
  }
  return false;
}

function declaredFromAllocator(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set?.get(identifier.name);
    if (!variable) continue;
    return variable.defs.some(
      (definition) =>
        definition.type === "Variable" &&
        definition.node?.type === "VariableDeclarator" &&
        allocatedValue(definition.node.init),
    );
  }
  return false;
}

function walkOwn(node, visit) {
  const stack = [node];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current.type !== "string") continue;
    if (FUNCTION_TYPES.has(current.type) && current !== node) continue;
    visit(current);
    for (const key of Object.keys(current)) {
      if (key === "parent") continue;
      const value = current[key];
      if (Array.isArray(value)) stack.push(...value);
      else if (value && typeof value.type === "string") stack.push(value);
    }
  }
}

function walkAll(node, visit) {
  const stack = [node];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current.type !== "string") continue;
    visit(current);
    for (const key of Object.keys(current)) {
      if (key === "parent") continue;
      const value = current[key];
      if (Array.isArray(value)) stack.push(...value);
      else if (value && typeof value.type === "string") stack.push(value);
    }
  }
}

function functionNodes(node) {
  const found = [];
  walkAll(node, (current) => {
    if (FUNCTION_TYPES.has(current.type)) found.push(current);
  });
  return found;
}

function seedsTickets(node) {
  let seeds = false;
  walkOwn(node, (current) => {
    if (current.type !== "CallExpression") return;
    if (current.callee?.type === "Identifier" && current.callee.name === "createTask") {
      seeds = true;
      return;
    }
    if (hasProperty(taskCreateData(current), "uniqueIndex")) seeds = true;
  });
  return seeds;
}

function recordsIssuedNumber(node) {
  let records = false;
  walkOwn(node, (current) => {
    if (current.type !== "CallExpression") return;
    const method = memberName(current.callee);
    if (method !== "update" && method !== "updateMany") return;
    if (memberName(current.callee.object) !== "project") return;
    const scope = current.arguments?.[0];
    walkOwn(scope ?? current, (inner) => {
      if (inner.type === "Property" && propertyName(inner.key) === "issuedUniqueIndex") {
        records = true;
      }
    });
  });
  return records;
}

export const ticketNumberWritesPlugin = {
  meta: { name: "hypertask-ticket-number", version: "1.0.0" },
  rules: {
    "allocator-sources": {
      meta: {
        type: "problem",
        schema: [],
        messages: { allocatorSources: MESSAGES.allocatorSources },
      },
      create(context) {
        if (relative(context.filename) !== ALLOCATOR) return {};
        return {
          "Program:exit"(node) {
            const seen = {
              taskAggregate: false,
              aliasAggregate: false,
              reservation: false,
            };
            walkAll(node, (current) => {
              if (current.type === "MemberExpression") {
                const owner = memberName(current.object);
                const method = memberName(current);
                if (method === "aggregate" && owner === "task") seen.taskAggregate = true;
                if (method === "aggregate" && owner === "taskNumberAlias") {
                  seen.aliasAggregate = true;
                }
              }
              if (propertyName(current.key ?? current) === "issuedUniqueIndex") {
                seen.reservation = true;
              }
            });
            const missing = [
              seen.taskAggregate ? null : "task.aggregate over uniqueIndex",
              seen.aliasAggregate ? null : "taskNumberAlias.aggregate over uniqueIndex",
              seen.reservation ? null : "the project.issuedUniqueIndex reservation",
            ].filter(Boolean);
            if (missing.length) {
              context.report({
                node,
                messageId: "allocatorSources",
                data: { missing: missing.join(", ") },
              });
            }
          },
        };
      },
    },
    "unbounded-allocation": {
      meta: {
        type: "problem",
        schema: [],
        messages: { unboundedAllocation: MESSAGES.unboundedAllocation },
      },
      create(context) {
        if (relative(context.filename) !== ALLOCATOR) return {};
        return {
          ForStatement(node) {
            if (node.test) {
              context.report({ node, messageId: "unboundedAllocation" });
            }
          },
        };
      },
    },
    "board-read-reservation": {
      meta: {
        type: "problem",
        schema: [],
        messages: { boardReadReservation: MESSAGES.boardReadReservation },
      },
      create(context) {
        if (relative(context.filename) !== BOARD_READ) return {};
        return {
          ObjectExpression(node) {
            if (!hasProperty(node, "uniqueIdentifier")) return;
            if (hasProperty(node, "issuedUniqueIndex")) return;
            context.report({ node, messageId: "boardReadReservation" });
          },
        };
      },
    },
    "move-names-old-keys": {
      meta: {
        type: "problem",
        schema: [],
        messages: { moveNamesOldKeys: MESSAGES.moveNamesOldKeys },
      },
      create(context) {
        if (relative(context.filename) !== MOVE_OPERATION) return {};
        let named = false;
        return {
          CallExpression(node) {
            if (
              node.callee?.type === "Identifier" &&
              node.callee.name === "nameMovedTicketKeys"
            ) {
              named = true;
            }
          },
          "Program:exit"(node) {
            if (!named) context.report({ node, messageId: "moveNamesOldKeys" });
          },
        };
      },
    },
    "update-path-allocation": {
      meta: {
        type: "problem",
        schema: [],
        messages: { updatePathAllocation: MESSAGES.updatePathAllocation },
      },
      create(context) {
        return {
          CallExpression(node) {
            const data = taskCallData(node, TASK_UPDATE_METHODS);
            if (!data) return;
            const written = data.properties.find(
              (property) =>
                property.type === "Property" &&
                propertyName(property.key) === "uniqueIndex",
            );
            if (!written) return;
            if (allocatedValue(written.value)) return;
            if (
              written.value.type === "Identifier" &&
              declaredFromAllocator(context.sourceCode, written.value)
            ) {
              return;
            }
            context.report({ node: written, messageId: "updatePathAllocation" });
          },
        };
      },
    },
    "manifest-records-issued": {
      meta: {
        type: "problem",
        schema: [],
        messages: { manifestRecordsIssued: MESSAGES.manifestRecordsIssued },
      },
      create(context) {
        if (relative(context.filename) !== MANIFEST_SEED) return {};
        return {
          "Program:exit"(node) {
            for (const declaration of functionNodes(node)) {
              if (!seedsTickets(declaration)) continue;
              if (recordsIssuedNumber(declaration)) continue;
              context.report({ node: declaration, messageId: "manifestRecordsIssued" });
            }
          },
        };
      },
    },
  },
};

export const ticketNumberWritesLintConfig = {
  files: ["src/**/*.{ts,tsx}"],
  plugins: { "hypertask-ticket-number": ticketNumberWritesPlugin },
  rules: {
    "hypertask-ticket-number/allocator-sources": "error",
    "hypertask-ticket-number/unbounded-allocation": "error",
    "hypertask-ticket-number/board-read-reservation": "error",
    "hypertask-ticket-number/move-names-old-keys": "error",
    "hypertask-ticket-number/manifest-records-issued": "error",
    "hypertask-ticket-number/update-path-allocation": "error",
  },
};
