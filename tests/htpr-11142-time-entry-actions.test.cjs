const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const { entryDraft } = loadModule("src/utils/time/timeCompHelpers.ts");
const { TimeEntryActions } = loadModule("src/app/time/TimeEntryActions.tsx");
const startedAt = new Date(2026, 7, 17, 9, 30).toISOString();
const running = { id: 1, taskId: 5, userId: 7, startedAt, endedAt: null, pausedAt: null, canManage: false };
const ended = { ...running, endedAt: startedAt };
const noop = async () => {};

function buttons(entry, currentUserId = 7) {
  const html = renderToStaticMarkup(React.createElement(TimeEntryActions, {
    entry, seconds: 5400, currentUserId, onSave: async () => true, onRemove: noop, onPause: noop, onResume: noop, onStop: noop,
    isSaving: false, isDeleting: false, isPausing: true, isResuming: false, isStopping: false,
  }));
  return [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(([, attributes, label]) => {
    assert.match(attributes, /type="button" class="text-text-light-gray hover:text-white-black"/);
    return attributes.includes("disabled") ? `${label} (disabled)` : label;
  });
}

test("editing starts from the entry's local day and rounded duration", () => {
  assert.deepEqual(entryDraft(startedAt, 5400), { date: "2026-08-17", hours: "1", minutes: "30" });
  assert.deepEqual(entryDraft(startedAt, 3599), { date: "2026-08-17", hours: "1", minutes: "0" });
  assert.deepEqual(entryDraft(startedAt, 0), { date: "2026-08-17", hours: "0", minutes: "1" });
});

test("row actions follow timer state and ownership", () => {
  assert.deepEqual(buttons(running), ["Pause (disabled)", "Stop", "Delete"]);
  assert.deepEqual(buttons({ ...running, pausedAt: startedAt }), ["Resume", "Stop", "Delete"]);
  assert.deepEqual(buttons(ended), ["Edit", "Delete"]);
  assert.deepEqual(buttons({ ...running, canManage: true }, 8), ["Delete"]);
  assert.deepEqual(buttons({ ...ended, canManage: true }, 8), ["Edit", "Delete"]);
  assert.deepEqual(buttons(ended, 8), []);
});
