const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const ROTATE = "src/app/api/users/api-keys/[id]/rotate/route.ts";
const UPDATE = "src/app/api/users/api-keys/[id]/route.ts";
const CREATE = "src/app/api/users/api-keys/route.ts";
const AI_CHOICE = "src/app/api/users/onboarding-ai-choice/route.ts";
const RESET_TRIAL = "src/app/api/users/reset-trial/route.ts";

test("every touched user route parses its payload through a zod schema", () => {
  for (const file of [ROTATE, UPDATE, CREATE, AI_CHOICE, RESET_TRIAL]) {
    const source = read(file);
    assert.match(source, /import \{ z \} from ["']zod["']/, file);
    assert.match(source, /z\.object\(\{/, file);
    assert.match(source, /safeParse\(/, file);
    assert.match(source, /status: 400/, `${file} must reject a bad payload`);
    assert.doesNotMatch(source, /\bbody\./, `${file} still reads unvalidated body fields`);
  }
});

test("schemas keep the payloads the settings and onboarding screens send", () => {
  const rotate = read(ROTATE);
  assert.match(rotate, /\.max\(API_KEY_MAX_EXPIRY_DAYS\)/);
  assert.match(rotate, /\.nullable\(\)\s*\.optional\(\)/);
  const update = read(UPDATE);
  assert.match(update, /expiresInDays is required/);
  assert.match(update, /\.nullable\(\)/);
  assert.match(read(CREATE), /name: z\.string\(\)/);
  const aiChoice = read(AI_CHOICE);
  assert.match(aiChoice, /z\.enum\(AI_TOOLS\)/);
  for (const tool of ["claude-code", "chatgpt", "builtin"]) {
    assert.ok(aiChoice.includes(`"${tool}"`), `${tool} must stay allowed`);
  }
  const resetTrial = read(RESET_TRIAL);
  assert.match(resetTrial, /userId: z\.number\(\)\.int\(\)\.positive\(\)/);
  assert.match(resetTrial, /force: z\.boolean\(\)/);
});
