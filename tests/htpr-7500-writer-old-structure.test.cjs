const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const load = require("jiti")(__filename, {
  interopDefault: true, alias: { "@": path.join(root, "src") }, fsCache: false,
});
const registry = load(path.join(root, "src/lib/ai/prompts/registry.ts"));
const digest = (value) => require("node:crypto").createHash("sha256").update(JSON.stringify(value)).digest("hex");

test("production and HTPR-7500 prompt parts preserve their exact original bytes", () => {
  for (const [id, expected] of [
    ["task-authoring-web-style", "c42eeb47023620e8d2365e9e4c00baf42586c4f6858df463b32a38cb743f3699"],
    ["task-writer-board-research-web-rules", "36266a8c3a0be5646da12990a9e1263a0c75c4073b024124f205d5273312405a"],
    ["task-authoring-web-old-structure-style", "ead72cb11838c4e21c95c4dd11be6a7ab936e9db0eee85db79e87836176fe738"],
    ["task-writer-board-research-web-old-structure-rules", "cf72bc1102e777032ef19bdcc62508e58ff417b8e3039bf3d3d9d2f9c6eb4bd1"],
  ]) assert.equal(digest(registry.PROMPTS[id].parts), expected, id);
});


