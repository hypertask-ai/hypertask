const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const FLAG = "htpr-8043-answer-buttons";
const { extractQuestionAnswerChoices } = loadModule("src/lib/ai/questionAnswerChoices.ts");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
test("the flag is a feature held at Owner + QA", () => {
  const mod = loadModule("src/lib/flags/definitions/htpr-8043-answer-buttons.ts");
  assert.equal(mod.HTPR_8043_ANSWER_BUTTONS_FLAG, FLAG);
  assert.equal(mod.default.key, FLAG);
  assert.equal(mod.default.kind, "feature");
  assert.equal(mod.default.defaultMode, "OWNER_AND_QA");
  assert.equal(mod.default.releaseRisk.risk, "small");
});
test("clear yes or no questions offer Yes and No", () => {
  assert.deepEqual(extractQuestionAnswerChoices("Should I create the ticket?"), ["Yes", "No"]);
  assert.deepEqual(extractQuestionAnswerChoices("Do you want me to continue?"), ["Yes", "No"]);
  assert.deepEqual(extractQuestionAnswerChoices("Would you like the short version?"), ["Yes", "No"]);
  assert.deepEqual(extractQuestionAnswerChoices("Is it okay to move it to Done?"), ["Yes", "No"]);
});
test("numbered and bulleted options after a question become buttons", () => {
  assert.deepEqual(extractQuestionAnswerChoices("Which option do you want?\n1. Fast\n2. Safe\n3. Thorough"), ["Fast", "Safe", "Thorough"]);
  assert.deepEqual(extractQuestionAnswerChoices("Pick one:\n- Keep the draft\n- Delete the draft\nWhich should I do?"), ["Keep the draft", "Delete the draft"]);
  assert.deepEqual(extractQuestionAnswerChoices("Which one?\n* First\n* Second"), ["First", "Second"]);
});
test("explicit Option A and Option B lines become buttons", () => {
  assert.deepEqual(extractQuestionAnswerChoices("Which approach should I take?\nOption A: Add a flag\nOption B: Reuse the parser"), ["Option A: Add a flag", "Option B: Reuse the parser"]);
  assert.deepEqual(extractQuestionAnswerChoices("Which one?\n- Option A: Fast\n- Option B: Safe"), ["Option A: Fast", "Option B: Safe"]);
});
test("either-or questions split into two choices", () => {
  assert.deepEqual(extractQuestionAnswerChoices("Should I use Postgres or SQLite?"), ["use Postgres", "SQLite"]);
  assert.deepEqual(extractQuestionAnswerChoices("Would you rather ship today or wait for QA?"), ["ship today", "wait for QA"]);
  assert.deepEqual(extractQuestionAnswerChoices("Which do you prefer: short or detailed?"), ["short", "detailed"]);
});
test("a summary list above a yes or no question offers Yes and No", () => {
  assert.deepEqual(extractQuestionAnswerChoices("Completed:\n- Created the ticket\n- Assigned the owner\nShould I continue?"), ["Yes", "No"]);
});
test("never more than four buttons", () => {
  const choices = extractQuestionAnswerChoices("Which one?\n1. One\n2. Two\n3. Three\n4. Four\n5. Five");
  assert.equal(choices.length, 4);
  assert.deepEqual(choices, ["One", "Two", "Three", "Four"]);
});
test("plain non-question messages and streaming text offer no buttons", () => {
  assert.deepEqual(extractQuestionAnswerChoices("Here is the summary.\nEverything is done."), []);
  assert.deepEqual(extractQuestionAnswerChoices("Here are the steps:\n1. Open the file\n2. Save it"), []);
  assert.deepEqual(extractQuestionAnswerChoices("1. One\n2. Two"), []);
  assert.deepEqual(extractQuestionAnswerChoices("What is the difference between them?"), []);
  assert.deepEqual(extractQuestionAnswerChoices("Should I continue?", true), []);
  assert.deepEqual(extractQuestionAnswerChoices(""), []);
});
test("MessageList gates the answer buttons on the flag and sends the tapped answer", () => {
  const list = read("src/components/AI_CHAT/MessageList.tsx");
  assert.match(list, /useFlag\(HTPR_8043_ANSWER_BUTTONS_FLAG\)/);
  assert.match(list, /if \(answerButtonsEnabled && latestAssistantMessage\) answerChoices = extractQuestionAnswerChoices/);
  assert.match(list, /\{answerButtonsEnabled && latestAssistantMessage && answerChoices\.length > 0 && \(/);
  assert.match(list, /handleSendMessage\(choice\)/);
  assert.match(list, /setAnsweredMessageId\(latestAssistantMessage\.id\)/);
  assert.match(list, /surface: "answer-choices", chipType: "answer-choice"/);
  assert.match(list, /kind: "clicked", text: choice, index, chipType: "answer-choice"/);
  const chipEvents = read("src/lib/ai/chipEvents.ts");
  assert.match(chipEvents, /AI_CHIP_SURFACES = \[[^\]]*"answer-choices"/);
  assert.match(chipEvents, /AI_CHIP_TYPES = \[[^\]]*"answer-choice"/);
});
