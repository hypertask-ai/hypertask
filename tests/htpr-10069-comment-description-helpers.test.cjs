const assert = require("node:assert/strict");
const test = require("node:test");
const { createJiti } = require("jiti");
const helpers = createJiti(__filename)("../src/hooks/Task Detail/CommentAndDescriptionHooks/commentAndDescriptionHelpers.ts");
const { normalizeCommentsQueryPayload, idsAreEqual, getUnreadSnapshot, openNewComments, findCommentIndexAgainstActivity, shouldEditDescription } = helpers;
const at = "2026-10-17T12:00:00Z";
const comment = (id, extra = {}) => ({ id: String(id), creatorId: 2, createdAt: "2026-10-18T12:00:00Z", seen: [], ...extra });

test("normalizes legacy, object and missing query payloads", () => {
  const comments = [comment(1)], activities = [{ id: 3 }];
  assert.deepEqual(normalizeCommentsQueryPayload(comments), { comments, lastReadAt: null, agentRunActivities: [] });
  assert.deepEqual(normalizeCommentsQueryPayload({ comments, lastReadAt: at, agentRunActivities: activities }), { comments, lastReadAt: at, agentRunActivities: activities });
  assert.deepEqual(normalizeCommentsQueryPayload(undefined), { comments: [], lastReadAt: null, agentRunActivities: [] });
});
test("snapshots exclude own comments and activities, but include agents and unread timestamps", () => {
  const comments = [comment(1), comment(2, { creatorId: 7 }), comment(3, { activity: true }), comment(4, { creatorId: 7, agentId: 8 }), comment(5, { createdAt: at })];
  const first = getUnreadSnapshot(comments, 42, 7, at, null, []);
  assert.deepEqual(first.ids, [1, 4]);
  const next = getUnreadSnapshot([comments[3], comment(6)], 42, 7, null, first.snapshot, first.ids);
  assert.deepEqual(next.ids, [4, 6]);
  assert.equal(first.snapshot.knownCommentIds.has(6), false);
  assert.equal(next.snapshot.lastReadAt, at);
  assert.deepEqual(getUnreadSnapshot([comment(9)], 43, 7, null, next.snapshot, next.ids).ids, [9]);
});
test("invalid dates fall back to seen state and invalid ids never enter snapshots", () => {
  const comments = [comment(1, { createdAt: "invalid", seen: [7] }), comment(2), comment("invalid")];
  assert.deepEqual(getUnreadSnapshot(comments, 42, 7, "invalid", null, []).ids, [2]);
  assert.deepEqual(getUnreadSnapshot([comment(3, { creator: { id: 7 } })], 42, 7, null, null, []).ids, []);
});
test("stacking opens new rows without mutating previous state", () => {
  const previous = { 0: true, 1: false }, comments = [comment(1), comment(2)];
  assert.deepEqual(openNewComments(comments, [1], previous), { 0: false, 1: false });
  assert.equal(previous[0], true);
  assert.equal(openNewComments(comments, [2], previous), previous);
  assert.equal(idsAreEqual([1, 2], [1, 2]), true);
  assert.equal(idsAreEqual([1, 2], [2, 1]), false);
  assert.equal(idsAreEqual([1], []), false);
});
test("reaction targets and description editing retain their boundaries", () => {
  assert.equal(findCommentIndexAgainstActivity([comment(1), comment(2, { activity: true })]), 0);
  assert.equal(findCommentIndexAgainstActivity([]), -1);
  for (const text of ["", "<p></p>", "empty"]) assert.equal(shouldEditDescription(text, 1, "empty"), true);
  assert.equal(shouldEditDescription("<p>Description</p>", 0, "empty"), true);
  assert.equal(shouldEditDescription("<p>Description</p>", 1, "empty"), false);
  assert.equal(shouldEditDescription("content", 1, "empty", true), true);
});
