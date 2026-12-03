const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { Linter, ESLint } = require("eslint");
const parser = require("@typescript-eslint/parser");

const root = resolve(__dirname, "..");
const rulePromise = import("../eslint-local-rules/ticket-number-writes.mjs");

const ALLOCATOR = "src/utils/controllers/tasks/getNextUniqueTaskIndex.ts";
const BOARD_READ = "src/utils/controllers/projects/getAllIncludes.ts";
const MOVE_OPERATION = "src/lib/mcp/operations/tasks/move/operation.ts";
const MANIFEST_SEED = "src/lib/mcp/boards/createBoardFromManifest.ts";

async function lint(code, filename) {
  const { ticketNumberWritesLintConfig } = await rulePromise;
  return new Linter({ cwd: root }).verify(
    code,
    [
      {
        files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
        languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      },
      ticketNumberWritesLintConfig,
    ],
    { filename: resolve(root, filename), allowInlineConfig: false },
  );
}

function realFile(file) {
  return readFileSync(resolve(root, file), "utf8");
}

function only(messages, ruleId) {
  const matched = messages.filter((message) => message.ruleId === `hypertask-ticket-number/${ruleId}`);
  assert.equal(matched.length, 1, JSON.stringify(messages.map((message) => [message.ruleId, message.message]), null, 1));
  assert.deepEqual(
    messages.filter((message) => message.ruleId !== `hypertask-ticket-number/${ruleId}`),
    [],
  );
  return matched[0];
}

const htp9634Allocator = [
  'import type { PrismaClient } from "@prisma/client";',
  "",
  'import prisma from "@/lib/prisma";',
  "",
  'type TaskIndexDb = Pick<PrismaClient, "task">;',
  "",
  "export const getNextUniqueTaskIndex = async (",
  "  projectId: number,",
  "  db: TaskIndexDb = prisma,",
  "): Promise<number> => {",
  "  const result = await db.task.aggregate({",
  "    where: { projectId },",
  "    _max: { uniqueIndex: true },",
  "  });",
  "",
  "  return (result._max.uniqueIndex ?? 0) + 1;",
  "};",
].join("\n");

const htp9535AttemptLoop = [
  'import type { PrismaClient } from "@prisma/client";',
  "",
  'import prisma from "@/lib/prisma";',
  "",
  "const ALLOCATION_ATTEMPTS = 8;",
  "",
  'type TaskIndexDb = Pick<PrismaClient, "task" | "taskNumberAlias" | "project">;',
  "",
  "export const getNextUniqueTaskIndex = async (",
  "  projectId: number,",
  "  db: TaskIndexDb = prisma,",
  "): Promise<number> => {",
  "  for (let attempt = 0; attempt < ALLOCATION_ATTEMPTS; attempt += 1) {",
  "    const [tasks, aliases, project] = await Promise.all([",
  "      db.task.aggregate({ where: { projectId }, _max: { uniqueIndex: true } }),",
  "      db.taskNumberAlias.aggregate({ where: { projectId }, _max: { uniqueIndex: true } }),",
  "      db.project.findUnique({ where: { id: projectId }, select: { issuedUniqueIndex: true } }),",
  "    ]);",
  '    if (!project) throw new Error("Board not found while allocating a task number");',
  "    const next = Math.max(",
  "      project.issuedUniqueIndex,",
  "      tasks._max.uniqueIndex ?? 0,",
  "      aliases._max.uniqueIndex ?? 0,",
  "    ) + 1;",
  "    const saved = await db.project.updateMany({",
  "      where: { id: projectId, issuedUniqueIndex: { lt: next } },",
  "      data: { issuedUniqueIndex: next },",
  "    });",
  "    if (saved.count === 1) return next;",
  "  }",
  '  throw new Error("Board task number changed while it was being allocated");',
  "};",
].join("\n");

const htp9542MoveResponse = [
  "export async function POST(request: NextRequest) {",
  "  const sessionAgent = await getMcpSessionAgentSummary(ctx.agentId, user.id);",
  "  const agentField = sessionAgent ? { agent: sessionAgent } : {};",
  "",
  "  if (!fullTask) {",
  "    return NextResponse.json(",
  "      {",
  "        success: true,",
  "        task: mapTaskToDetail(result.task!, user.id),",
  '        message: "Task moved successfully",',
  "        ...agentField,",
  "      },",
  "      { status: 200 }",
  "    );",
  "  }",
  "",
  "  return NextResponse.json(",
  "    {",
  "      success: true,",
  "      task: mapTaskToDetail(fullTask, user.id),",
  '      message: "Task moved successfully",',
  "      ...agentField,",
  "    },",
  "    { status: 200 }",
  "  );",
  "}",
].join("\n");

const htp9535BoardRead = [
  "export const projectBootstrapSelect = {",
  "  teamId: true,",
  "  sorting_mode: true,",
  "  uniqueIdentifier: true,",
  "  timeTrackingEnabled: true,",
  "  showTimeTotals: true,",
  "};",
].join("\n");

const htp9535ManifestSeed = [
  "export async function createBoardFromManifest(manifest: Manifest, projectId: number) {",
  "  const tasksOut: CreateBoardTaskResult[] = [];",
  "  for (const task of manifest.tasks) {",
  "    const createdTask = await createTask({",
  "      projectId,",
  "      title: task.title,",
  "      description: task.description ?? '',",
  "    });",
  "    tasksOut.push({",
  "      id: createdTask.id,",
  "      uniqueIndex: createdTask.uniqueIndex,",
  "      projectId: createdTask.projectId,",
  "      title: createdTask.title,",
  "    });",
  "  }",
  "  return tasksOut;",
  "}",
].join("\n");

test("the HTPR-9634 allocator that only reads task rows fails and names the alias rows and the board reservation", async () => {
  const message = only(await lint(htp9634Allocator, ALLOCATOR), "allocator-sources");
  assert.match(message.message, /taskNumberAlias\.aggregate/);
  assert.match(message.message, /project\.issuedUniqueIndex/);
});

test("the HTPR-9535 fixed attempt loop fails and names the retry until project.updateMany records the number", async () => {
  const message = only(await lint(htp9535AttemptLoop, ALLOCATOR), "unbounded-allocation");
  assert.match(message.message, /project\.updateMany/);
});

test("the HTPR-9542 move response that skips the old keys fails and names nameMovedTicketKeys", async () => {
  const message = only(await lint(htp9542MoveResponse, MOVE_OPERATION), "move-names-old-keys");
  assert.match(message.message, /nameMovedTicketKeys/);
});

test("the HTPR-9535 board read that drops the reserved number fails and names issuedUniqueIndex", async () => {
  const message = only(await lint(htp9535BoardRead, BOARD_READ), "board-read-reservation");
  assert.match(message.message, /issuedUniqueIndex/);
});

test("the HTPR-9535 manifest seed that never records the issued number fails and names the board write", async () => {
  const message = only(await lint(htp9535ManifestSeed, MANIFEST_SEED), "manifest-records-issued");
  assert.match(message.message, /project\.issuedUniqueIndex/);
});

test("an update that derives uniqueIndex again fails and names getNextUniqueTaskIndex", async () => {
  const messages = await lint(
    [
      "export async function renumber(taskId: number, position: number) {",
      "  await prisma.task.update({",
      "    where: { id: taskId },",
      "    data: { uniqueIndex: position + 1 },",
      "  });",
      "  const next = position + 1;",
      "  await prisma.task.updateMany({",
      "    where: { projectId },",
      "    data: { uniqueIndex: next },",
      "  });",
      "}",
    ].join("\n"),
    "src/lib/tasks/renumber.ts",
  );
  const matched = messages.filter((message) => message.ruleId === "hypertask-ticket-number/update-path-allocation");
  assert.equal(matched.length, 2, JSON.stringify(messages.map((message) => [message.ruleId, message.message]), null, 1));
  for (const message of matched) assert.match(message.message, /getNextUniqueTaskIndex/);
});

test("an update that writes the allocated number passes", async () => {
  assert.deepEqual(
    await lint(
      [
        "export async function renumber(taskId: number, projectId: number) {",
        "  const uniqueIndex = await getNextUniqueTaskIndex(projectId);",
        "  await prisma.task.update({ where: { id: taskId }, data: { uniqueIndex } });",
        "  await prisma.task.updateMany({",
        "    where: { projectId },",
        "    data: { uniqueIndex: await getNextUniqueTaskIndex(projectId) },",
        "  });",
        "}",
      ].join("\n"),
      "src/lib/tasks/renumber.ts",
    ),
    [],
  );
});

test("the allocator, board read, move operation and manifest seed pass the rules on the real code", async () => {
  for (const file of [ALLOCATOR, BOARD_READ, MOVE_OPERATION, MANIFEST_SEED]) {
    assert.deepEqual(await lint(realFile(file), file), [], file);
  }
});

test("a real task update that does not touch uniqueIndex passes", async () => {
  const file = "src/lib/taskCardActions/writeProbe.ts";
  assert.deepEqual(await lint(realFile(file), file), [], file);
});

test("the real ESLint config enforces every ticket number rule as an error", async () => {
  const eslint = new ESLint({ cwd: root });
  const config = await eslint.calculateConfigForFile(ALLOCATOR);
  for (const rule of [
    "allocator-sources",
    "unbounded-allocation",
    "board-read-reservation",
    "move-names-old-keys",
    "manifest-records-issued",
    "update-path-allocation",
  ]) {
    assert.equal(config.rules[`hypertask-ticket-number/${rule}`][0], 2, rule);
  }
});
