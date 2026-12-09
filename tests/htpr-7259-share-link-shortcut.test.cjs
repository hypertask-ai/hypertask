const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { KeyCodes } = loadModule("src/lib/constants/keyboard-handler.ts");
const { taskDetailNavigationKeymap } = loadModule("src/app/detail/[...slug]/taskDetailNavigationKeymap.ts", {
  "@/lib/configs/taskDetail.config": { default: {} },
  "@/lib/keyboard/archiveShortcutGuard": { shouldRunArchiveShortcut: () => false },
  "@/lib/taskDetailArchiveNavigation": { shouldAdvanceAfterNotificationArchive: () => false },
  "@/models/enums": { CommandMode: {} },
  "@/lib/constants/keyboard-handler": { KeyCodes },
  "@/lib/errors/userError": { notifyError: () => {} },
});

function pressCopyShortcut(sharedLink, shiftKey) {
  const copied = [];
  const context = {
    sharedLink,
    currentTask: { id: 1, title: "Trustpilot section", ticketNumber: "inne-1809" },
    copySharedTaskURL: (id) => copied.push(["url", id]),
    copySharedTaskFormattedURL: (id, title, ticketNumber) => copied.push(["formatted", id, title, ticketNumber]),
  };
  const event = { keyCode: KeyCodes.PERIOD, shiftKey, altKey: false, preventDefault: () => {} };
  const command = taskDetailNavigationKeymap(context, event, true).find((candidate) => candidate.matches());
  return { command, result: command.run(), copied };
}

test("copy public link shortcuts do not crash before the share link has loaded", () => {
  const url = pressCopyShortcut(undefined, true);
  assert.equal(url.command.action, "copySharedUrl");
  assert.deepEqual(url.copied, [["url", undefined]]);
  assert.equal(url.result.stop, true);

  const formatted = pressCopyShortcut(undefined, false);
  assert.equal(formatted.command.action, "copySharedFormattedUrl");
  assert.deepEqual(formatted.copied, [["formatted", undefined, "Trustpilot section", "inne-1809"]]);
});

test("still allowed: copy public link shortcuts copy the loaded share link", () => {
  assert.deepEqual(pressCopyShortcut({ id: "share-abc" }, true).copied, [["url", "share-abc"]]);
  assert.deepEqual(pressCopyShortcut({ id: "share-abc" }, false).copied, [
    ["formatted", "share-abc", "Trustpilot section", "inne-1809"],
  ]);
});
