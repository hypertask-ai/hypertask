const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Linter } = require("eslint");
const tsParser = require("@typescript-eslint/parser");

const root = path.join(__dirname, "..");
const ruleId = "api-boundary-schema/require-parsed-json";
const message =
  "Parse request JSON at the API boundary with a Zod schema (.safeParse) instead of trusting raw req.json().";

async function lint(source, file) {
  const { apiBoundarySchemaLintConfig } = await import("../eslint-local-rules/api-boundary-schema.mjs");
  const config = [
    { files: ["**/*.{ts,tsx}"], languageOptions: { parser: tsParser } },
    apiBoundarySchemaLintConfig,
  ];
  const messages = new Linter().verify(source, config, {
    filename: path.join(root, file),
    allowInlineConfig: false,
  });
  assert.deepEqual(messages.filter((entry) => entry.fatal), [], file);
  return messages;
}

test("new route calling req.json without a schema fails", async () => {
  const messages = await lint(
    "export async function POST(req: Request) {\n  const body = await req.json();\n  return Response.json(body);\n}",
    "src/app/api/example-new/route.ts",
  );
  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, ruleId);
  assert.equal(messages[0].message, message);
});

test("new route parsing with zod safeParse passes", async () => {
  const messages = await lint(
    'import { z } from "zod";\nconst schema = z.object({ name: z.string() });\nexport async function POST(req: Request) {\n  const parsed = schema.safeParse(await req.json());\n  if (!parsed.success) return new Response(null, { status: 400 });\n  return Response.json(parsed.data);\n}',
    "src/app/api/example-parsed/route.ts",
  );
  assert.deepEqual(messages, []);
});

test("new route without req.json passes", async () => {
  const messages = await lint(
    "export async function GET() {\n  return Response.json({ ok: true });\n}",
    "src/app/api/example-get/route.ts",
  );
  assert.deepEqual(messages, []);
});

const route = "src/app/api/example-handler/route.ts";
const schemaImport = 'import { bodySchema } from "@/lib/parse/schema";\n';
const unvalidated = {
  "renamed request parameter":
    "export async function POST(incoming) { return Response.json(await incoming.json()); }",
  "renamed parameter in an arrow handler":
    "export const POST = async (incoming: Request) => Response.json(await incoming.json());",
  "renamed parameter in a wrapped handler":
    "export const POST = wrapX(async (incoming) => Response.json(await incoming.json()));",
  "renamed parameter in a handler passed by name":
    "async function save(incoming: Request) { return Response.json(await incoming.json()); }\nexport const POST = wrapX(save);",
  "renamed parameter in an aliased export":
    "async function save(incoming: Request) { return Response.json(await incoming.json()); }\nexport { save as POST };",
  "unrelated JSON.parse":
    "export async function POST(req) { const seen = JSON.parse(cached); return Response.json([seen, await req.json()]); }",
  "unrelated schema import":
    `${schemaImport}export async function POST(req) { return Response.json(await req.json()); }`,
  "auth helper named validate":
    "export async function POST(req) { const user = await validateMcpAuth(req); return Response.json([user, await req.json()]); }",
  "number parsing":
    "export async function POST(req) { const { id } = await req.json(); return Response.json([parseInt(id), Number.parseInt(id), Date.parse(id)]); }",
  "validation in a sibling handler":
    `${schemaImport}export async function PATCH(req) { return Response.json(bodySchema.parse(await req.json())); }\nexport async function POST(req) { return Response.json(await req.json()); }`,
  "raw read in a shared helper used by an unvalidated handler":
    `${schemaImport}const read = (request) => request.json();\nexport async function PATCH(req) { return Response.json(bodySchema.parse(await read(req))); }\nexport async function POST(req) { return Response.json(await read(req)); }`,
};

for (const [name, source] of Object.entries(unvalidated)) {
  test(`fails: ${name}`, async () => {
    const messages = await lint(source, route);
    assert.deepEqual(messages.map((entry) => entry.ruleId), [ruleId]);
  });
}

test("an unvalidated POST is the call reported beside a validated PATCH", async () => {
  const messages = await lint(
    `${schemaImport}export async function PATCH(req) {\n  return Response.json(bodySchema.parse(await req.json()));\n}\nexport async function POST(req) {\n  return Response.json(await req.json());\n}`,
    route,
  );
  assert.deepEqual(messages.map((entry) => entry.line), [6]);
});

const validated = {
  "renamed parameter through safeParse":
    `${schemaImport}export async function POST(incoming) { return Response.json(bodySchema.safeParse(await incoming.json())); }`,
  "local helper that validates":
    `${schemaImport}const read = async (request) => bodySchema.parse(await request.json());\nexport const POST = wrapX(async (incoming) => Response.json(await read(incoming)));`,
  "named parser given the body":
    "export async function POST(incoming) { let body; body = await incoming.json(); return Response.json(parseInput(body)); }",
  "json read from an upstream response":
    "export async function POST(incoming) { const response = await fetch(url); return Response.json(await response.json()); }",
};

for (const [name, source] of Object.entries(validated)) {
  test(`passes: ${name}`, async () => {
    assert.deepEqual(await lint(source, route), []);
  });
}

test("baseline-listed route exceeding its allowance fails", async () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, "eslint-local-rules/api-boundary-schema-baseline.json"), "utf8"),
  );
  const [file, count] = Object.entries(baseline)[0];
  const calls = Array.from({ length: count + 1 }, (_, index) => `  const body${index} = await req.json();`);
  const source = [
    "export async function POST(req: Request) {",
    ...calls,
    "  return Response.json({});",
    "}",
  ].join("\n");
  const messages = await lint(source, file);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, ruleId);
  assert.equal(messages[0].message, message);
});

test("every baseline entry exists on disk with a positive integer count", () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, "eslint-local-rules/api-boundary-schema-baseline.json"), "utf8"),
  );
  const entries = Object.entries(baseline);
  assert.ok(entries.length > 0);
  for (const [file, count] of entries) {
    assert.ok(fs.existsSync(path.join(root, file)), file);
    assert.ok(Number.isInteger(count) && count > 0, file);
  }
  assert.deepEqual(Object.keys(baseline), Object.keys(baseline).sort());
});
