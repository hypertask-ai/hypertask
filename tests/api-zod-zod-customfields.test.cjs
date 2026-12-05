const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const apiDir = path.join(__dirname, "..", "src", "app", "api", "customFields");
const read = (file) => fs.readFileSync(path.join(apiDir, file), "utf8");
const objectKeys = (source) =>
  [...source.matchAll(/z\.object\(\{([\s\S]*?)\n\}\)/g)].flatMap(([, body]) =>
    [...body.matchAll(/^ {2}(\w+):/gm)].map(([, key]) => key)
  );

const routes = [
  { file: "route.ts", schemas: "./_lib/schemas", keys: ["projectId", "name", "type", "fieldId", "showInRail", "showInTable"] },
  { file: "reorder/route.ts", schemas: "../_lib/schemas", keys: ["projectId", "orderedFieldIds"] },
  { file: "value/route.ts", schemas: "../_lib/schemas", keys: ["fieldId", "taskId", "value"] },
];

for (const route of routes) {
  test(`${route.file} parses its payload with the shared zod schemas`, () => {
    const source = read(route.file);
    assert.match(source, new RegExp(`from "${route.schemas.replace(".", "\\.")}"`));
    assert.match(source, /readJsonBody<unknown>\(request, \{/);
    assert.match(source, /safeParse\(bodyResult\.body\)/);
    assert.match(source, /if \(!bodyResult\.ok\) return bodyResult\.response;/);
    assert.match(source, /invalidJson: \(\) => NextResponse\.json\(\{ error: "Invalid JSON" \}, \{ status: 400 \}\)/);
    assert.doesNotMatch(source, /await request\.json\(\)/);
    assert.doesNotMatch(source, /Awaited<ReturnType<typeof request\.json>>/);
    assert.doesNotMatch(source, /\bas Request\b/);
    assert.doesNotMatch(source, /parseInt\((projectId|taskId|fieldId)\)/);
    assert.doesNotMatch(source, /:\s*any\b/);
    assert.doesNotMatch(source, /\/\/|^\s*\*/m);
    const keys = objectKeys(source);
    for (const key of route.keys) {
      assert.ok(keys.includes(key), `${route.file} schema is missing ${key}`);
    }
  });
}

test("_lib/schemas.ts coerces ids and rejects empty values", () => {
  const schemas = read("_lib/schemas.ts");
  const names = ["positiveIntegerIdSchema", "customFieldIdSchema", "customFieldNameSchema", "customFieldTypeNameSchema", "customFieldOptionsSchema", "customFieldIdListSchema", "customFieldValueSchema"];
  for (const name of names) {
    assert.match(schemas, new RegExp(`export const ${name}\\b`));
  }
  assert.match(schemas, /Number\.isInteger\(value\) && value > 0/);
  assert.match(schemas, /value\.length > 0/);
  assert.match(schemas, /\.min\(1/);
});
