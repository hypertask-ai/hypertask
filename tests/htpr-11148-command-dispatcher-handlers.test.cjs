const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const { CommandMode } = loadModule("src/models/enums.ts");
const { createCommandDispatcher } = loadModule("src/components/commandDispatcher.ts", {
  "@/lib/agents/chatPaletteCommands": {}, "@/hooks/Kanban/mobileBoardGestures": {}, "react-hot-toast": {},
  "@/lib/errors/userError": {}, "@/lib/constants": {}, "@/lib/constants/aiEvents": {},
  "@/utils/helperFunctions/Views/ViewsHelperFunctions": {}, "@/lib/tours/types": {},
  "./Modals/Settings/settingsNavigation": { isSettingsSectionId: () => true }, "@/lib/snippets": {},
  "@/lib/timeQuickLog": {}, "@/lib/aiChatDisplayMode": {},
});

function run(mode, payload) {
  const calls = [];
  const context = new Proxy({}, {
    get: (_, name) => (...args) => { calls.push([name, ...args.filter((arg) => typeof arg !== "function")]); },
  });
  createCommandDispatcher(context).handleAction(CommandMode[mode], payload);
  return calls.filter(([name]) => !["setShowCommands", "setCommandMode"].includes(name));
}

for (const [mode, payload, expected] of [
  ["PinComment", undefined, [["commentFunctionHandler", "StarComment", "Public"]]],
  ["CopyTaskID", undefined, [["copyURLFunctionHandler", "ID"]]],
  ["ToggleSystemTheme", undefined, [["switchToTheme", "system"], ["boardCloseHandler"]]],
  ["Setting", "board-ai", [["openSettings", "board-ai"], ["setShowShortcuts", false], ["boardCloseHandler"]]],
  ["EditBoard", undefined, []],
]) {
  test(`${mode} runs its action exactly once`, () => assert.deepEqual(run(mode, payload), expected));
}

test("each command has a single owner across the dispatcher and its handler maps", () => {
  const source = ["commandDispatcher.ts", "taskCommandHandlers.ts", "themeCommandHandlers.ts"]
    .map((file) => fs.readFileSync(`${root}/src/components/${file}`, "utf8")).join("\n");
  const owners = [...source.matchAll(/(?:case |\[)CommandMode\.(\w+)\]?:/g)].map(([, mode]) => mode);
  assert.deepEqual(owners.filter((mode, index) => owners.indexOf(mode) !== index), []);
});
