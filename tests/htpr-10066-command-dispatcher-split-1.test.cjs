const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { CommandMode } = loadModule("src/models/enums.ts");
const { dispatchCommandGroup4 } = loadModule("src/components/commandDispatcherGroup4.ts", {
  "@/lib/errors/userError": { notifyError: assert.fail },
  "@/lib/constants": { default: { inboxRoute: "/inbox?active=1" } },
});

test("snooze opens reminders only when enabled, otherwise closes the palette", () => {
  for (const enabled of [false, true]) {
    const calls = [];
    dispatchCommandGroup4({
      myTasksSnoozeEnabled: enabled, boardCloseHandler: () => calls.push("close"),
      setCommandMode: mode => calls.push(mode),
      setShowCommands: update => calls.push(update({ show: true })),
    }, CommandMode.MyTasksSnooze);
    assert.deepEqual(calls, enabled
      ? [CommandMode.RemindMe, { show: true, mode: CommandMode.RemindMe }] : ["close"]);
  }
});

test("calendar updates preserve other settings and project inbox keeps its board", () => {
  let settings = { showWeekends: true, weekStartsOn: "sunday", view: "month" };
  const calls = [];
  const context = { _currentProject: { id: 15 },
    setCalendarSettings: update => { settings = update(settings); },
    boardCloseHandler: () => calls.push("close"), GoToHandler: url => calls.push(url) };
  dispatchCommandGroup4(context, CommandMode.ToggleCalendarWeekends);
  dispatchCommandGroup4(context, CommandMode.CalendarWeekStartsMonday);
  dispatchCommandGroup4(context, CommandMode.GotoProjectInbox);
  assert.deepEqual(settings, { showWeekends: false, weekStartsOn: "monday", view: "month" });
  assert.deepEqual(calls, ["close", "close", "/inbox?active=1&projectId=15"]);
});
