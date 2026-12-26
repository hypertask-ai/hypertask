const test = require("node:test");
const assert = require("node:assert/strict");
const { drawFirstPicture } = require("./helpers/firstPicture.cjs");

const VIEWER = 7;
const tag = (id, value) => ({ id, taskId: 42, labelId: `label-${id}`, label: { id: `label-${id}`, value } });
const boardTicket = {
  id: 42, projectId: 15, uniqueIndex: 31, ticketNumber: "htpr-31", title: "Card title", section: "Doing",
  description_: { content: "<p>Body</p>" }, assignees: [], priority: { priority_index: 2 },
  project: { id: 15, title: "Product" }, waitingOnUserId: VIEWER, waitingOnSetAt: "2026-12-01T10:00:00.000Z",
  taskLabels: [tag(9, "Later tag"), tag(3, "Earlier tag")],
};
const pullRequest = (number, lifecycle, checkState) => ({ id: `pr-${number}`, number, repositoryName: "hypertask", lifecycle, checkState, title: "Change", url: `https://github.test/${number}` });
const other = (id, title) => ({ id, projectId: 15, uniqueIndex: id, ticketNumber: `htpr-${id}`, title });
const loadedTicket = {
  ...boardTicket,
  pullRequests: [pullRequest(11, "merged", "passing"), pullRequest(12, "open", "failing")],
  relatedFromTasks: [{ id: 1, relationType: "Related", targetTask: other(50, "Sibling") }, { id: 2, relationType: "Related" }],
  relatedToTasks: [{ id: 3, relationType: "BlockedBy", sourceTask: other(51, "Waits for this") }],
};
const card = (options) => drawFirstPicture({ task: boardTicket, viewerId: VIEWER, viewerName: "Robin", ...options }).querySelector("[data-task-properties-rail]").textContent;

for (const onPhone of [false, true]) {
  const device = onPhone ? "phone" : "desktop";

  test(`${device}: a ticket that was loaded on hover opens with its pull requests and related tickets`, () => {
    assert.match(
      card({ onPhone, loadedTicket }),
      /Waiting onRobin· \d+dPriority[\s\S]*Add field[\s\S]*Pull requests#11 hypertaskMerged#12 hypertaskChecks redBlocksHTPR-51Waits for thisRelatedHTPR-50Sibling$/,
    );
  });

  test(`${device}: a ticket that is still loading opens with the facts the board has`, () => {
    const text = card({ onPhone });
    assert.match(text, /IDHTPR-31StatusDoingProjectProductWaiting on/);
    assert.doesNotMatch(text, /Pull requests|Related|Blocks|undefined/);
  });

  test(`${device}: tags start in the order the full page uses`, () => {
    assert.match(card({ onPhone }), /TagsEarlier tagLater tag/);
  });
}

test("a ticket waiting on an agent names the agent once it is loaded", () => {
  const waiting = { ...boardTicket, waitingOnUserId: null, waitingOnAgentId: "agent-a" };
  const text = card({ onPhone: false, task: waiting, loadedTicket: { ...waiting, waitingOnAgent: { id: "agent-a", displayName: "Helper" } } });
  assert.match(text, /Waiting onHelper· /);
});

test("facts that can arrive late stay below the facts the board already has", () => {
  const text = card({ onPhone: false, loadedTicket });
  assert.ok(text.startsWith(card({ onPhone: false })));
});

for (const onPhone of [false, true]) {
  test(`${onPhone ? "phone" : "desktop"}: a tag keeps the tight line height of the full page`, () => {
    const page = drawFirstPicture({ task: boardTicket, onPhone });
    const tags = [...page.querySelectorAll("[data-task-properties-rail] .bg-label-span")].filter((node) => node.textContent === "Later tag");
    assert.equal(tags.length, 1);
    assert.ok(tags[0].classList.contains("leading-none"));
    assert.ok(tags[0].classList.contains(onPhone ? "text-meta" : "text-dense"));
  });
}
