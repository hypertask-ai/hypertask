const assert = require("node:assert/strict");
const test = require("node:test");
const { loader } = require("./helpers/htpr-7260-ui.cjs");
const {
  getVirtualizeIndexes,
  getVirtualItemKey,
  getTaskOptions,
  getCommentOptions,
  getPinnedVirtualRange,
  updateCommentSavedContent,
} = loader()("src/hooks/Task Detail/taskDetailGlobalStateHelpers.ts");

test("virtual indexes offset desktop and mobile feeds", () => {
  const desktop = { totalCount: 7, taskInfoVirtualIndex: -1, descriptionVirtualIndex: 0, descriptionBottomVirtualIndex: 1, commentsStartVirtualIndex: 2, uploadingCommentsStartVirtualIndex: 5, numberOfComments: 3, numberOfUploadingComments: 2 };
  assert.deepEqual(getVirtualizeIndexes(false, 3, 2), desktop);
  assert.deepEqual(getVirtualizeIndexes(true, 0, 0), { ...desktop, totalCount: 3, taskInfoVirtualIndex: 0, descriptionVirtualIndex: 1, descriptionBottomVirtualIndex: 2, commentsStartVirtualIndex: 3, uploadingCommentsStartVirtualIndex: 3, numberOfComments: 0, numberOfUploadingComments: 0 });
});

test("virtual keys name structural rows, feed items and uploads", () => {
  const indexes = getVirtualizeIndexes(true, 2, 3);
  const key = index => getVirtualItemKey(index, indexes, [{ id: "comment-42" }, { id: "activity-7" }], [{ id: "upload-8" }, {}, { id: 0 }]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(key), ["task-info", "description", "description-bottom", "comment-42", "activity-7", "uploading-comment-upload-8", "uploading-comment-1", "uploading-comment-0"]);
  assert.equal(getVirtualItemKey(indexes.uploadingCommentsStartVirtualIndex, indexes, [], []), "uploading-comment-0");
});

test("task options keep defaults and derive task capabilities", () => {
  const defaults = { isApple: false, isArchived: false, hasNotifications: false, isKanban: false, hasSubtasks: false, hasParent: false, isStarred: false, showHistory: false, timeTrackingEnabled: false };
  assert.deepEqual(getTaskOptions(null, false, false), defaults);
  assert.deepEqual(getTaskOptions({ status: "Active", _count: { notifications: 0 }, subTasks: [], savedContent: [] }, false, false), defaults);
  assert.deepEqual(getTaskOptions({ status: "Archive", _count: { notifications: 2 }, subTasks: [{}], parentTaskId: 4, savedContent: [{}], project: { timeTrackingEnabled: true } }, true, true), { ...defaults, isApple: true, isArchived: true, hasNotifications: true, hasSubtasks: true, hasParent: true, isStarred: true, showHistory: true, timeTrackingEnabled: true });
});

test("comment options keep ownership, saved visibility and blocker rules", () => {
  const comment = { id: "42", creatorId: 985, savedContent: [{ type: "Public" }, { type: "Private" }] };
  const before = structuredClone(comment);
  assert.deepEqual(getCommentOptions(comment, { blockerCommentId: 42 }, 985, true, true), { isApple: true, isCurrentUserCreator: true, isPinned: true, blockerCommentEnabled: true, isBlocker: true, isStarred: true, creatorId: 985 });
  assert.deepEqual(comment, before);
  assert.equal(getCommentOptions(comment, null, 986, false, false).isCurrentUserCreator, false);
  assert.equal(getCommentOptions({ ...comment, activity: true }, null, 985, false, true).blockerCommentEnabled, false);
  assert.equal(getCommentOptions({ id: "1", creator: { id: 985 } }, null, 985, false, true).isCurrentUserCreator, true);
  assert.deepEqual(getCommentOptions(undefined, null, undefined, false, true), { isApple: false, isCurrentUserCreator: false, isPinned: false, blockerCommentEnabled: false, isBlocker: false, isStarred: false, creatorId: undefined });
});

test("pinned ranges cache top rows or only the description", () => {
  const normal = [20, 21];
  const desktop = getVirtualizeIndexes(false, 30, 0);
  assert.deepEqual(getPinnedVirtualRange(normal, true, desktop), [0, 1, 20, 21]);
  assert.deepEqual(getPinnedVirtualRange(normal, true, getVirtualizeIndexes(true, 30, 0)), [0, 1, 2, 20, 21]);
  assert.deepEqual(getPinnedVirtualRange(normal, false, desktop), [0, 20, 21]);
  assert.deepEqual(normal, [20, 21]);
});

test("saved comment updates replace or drop only the selected visibility", () => {
  const publicSave = { id: 1, type: "Public" };
  const privateSave = { id: 3, type: "Private" };
  const comments = [{ id: "42", savedContent: [publicSave, { id: 2, type: "Private" }] }, { id: "43" }];
  const before = structuredClone(comments);
  assert.deepEqual(updateCommentSavedContent(comments, "42", "Private", privateSave)[0].savedContent, [publicSave, privateSave]);
  assert.deepEqual(updateCommentSavedContent(comments, "42", "Private")[0].savedContent, [publicSave]);
  assert.deepEqual(updateCommentSavedContent(comments, "43", "Private", privateSave)[1].savedContent, [privateSave]);
  assert.deepEqual(updateCommentSavedContent(comments, "99", "Private", privateSave), comments);
  assert.deepEqual(comments, before);
});
