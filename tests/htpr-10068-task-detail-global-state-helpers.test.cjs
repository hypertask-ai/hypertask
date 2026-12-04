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

test("virtual rows preserve desktop and mobile offsets for empty and populated feeds", () => {
  for (const mobile of [false, true]) {
    for (const commentsLength of [0, 1, 20]) {
      for (const uploadingCommentsLength of [0, 2]) {
        const offset = mobile ? 1 : 0;
        assert.deepEqual(getVirtualizeIndexes(mobile, commentsLength, uploadingCommentsLength), {
          totalCount: offset + 2 + commentsLength + uploadingCommentsLength,
          taskInfoVirtualIndex: mobile ? 0 : -1,
          descriptionVirtualIndex: offset,
          descriptionBottomVirtualIndex: offset + 1,
          commentsStartVirtualIndex: offset + 2,
          uploadingCommentsStartVirtualIndex: offset + 2 + commentsLength,
          numberOfComments: commentsLength,
          numberOfUploadingComments: uploadingCommentsLength,
        });
      }
    }
  }
});

test("virtual keys distinguish structural rows, mixed feed items, and uploads", () => {
  for (const mobile of [false, true]) {
    const indexes = getVirtualizeIndexes(mobile, 2, 3);
    const key = index => getVirtualItemKey(index, indexes, [{ id: "comment-42" }, { id: "activity-7" }], [{ id: "upload-8" }, {}, { id: 0 }]);
    if (mobile) assert.equal(key(0), "task-info");
    assert.equal(key(indexes.descriptionVirtualIndex), "description");
    assert.equal(key(indexes.descriptionBottomVirtualIndex), "description-bottom");
    assert.equal(key(indexes.commentsStartVirtualIndex), "comment-42");
    assert.equal(key(indexes.commentsStartVirtualIndex + 1), "activity-7");
    assert.equal(key(indexes.uploadingCommentsStartVirtualIndex), "uploading-comment-upload-8");
    assert.equal(key(indexes.uploadingCommentsStartVirtualIndex + 1), "uploading-comment-1");
    assert.equal(key(indexes.uploadingCommentsStartVirtualIndex + 2), "uploading-comment-0");
    assert.equal(getVirtualItemKey(indexes.uploadingCommentsStartVirtualIndex, indexes, [], []), "uploading-comment-0");
  }
});

test("task command options retain defaults and task-derived capabilities", () => {
  const defaults = {
    isApple: false, isArchived: false, hasNotifications: false, isKanban: false,
    hasSubtasks: false, hasParent: false, isStarred: false, showHistory: false,
    timeTrackingEnabled: false,
  };
  assert.deepEqual(getTaskOptions(null, false, false), defaults);
  assert.deepEqual(getTaskOptions({ status: "Active", _count: { notifications: 0 }, subTasks: [], savedContent: [] }, false, false), defaults);
  assert.deepEqual(getTaskOptions({ status: "Archive", _count: { notifications: 2 }, subTasks: [{}], parentTaskId: 4, savedContent: [{}], project: { timeTrackingEnabled: true } }, true, true), {
    ...defaults, isApple: true, isArchived: true, hasNotifications: true,
    hasSubtasks: true, hasParent: true, isStarred: true, showHistory: true,
    timeTrackingEnabled: true,
  });
});

test("comment command options preserve ownership, saved visibility, and blocker rules", () => {
  const comment = { id: "42", creatorId: 985, savedContent: [{ type: "Public" }, { type: "Private" }] };
  const before = structuredClone(comment);
  assert.deepEqual(getCommentOptions(comment, { blockerCommentId: 42 }, 985, true, true), {
    isApple: true, isCurrentUserCreator: true, isPinned: true, blockerCommentEnabled: true,
    isBlocker: true, isStarred: true, creatorId: 985,
  });
  assert.deepEqual(comment, before);
  assert.equal(getCommentOptions(comment, null, 986, false, false).isCurrentUserCreator, false);
  assert.equal(getCommentOptions(comment, null, 985, false, false).blockerCommentEnabled, false);
  assert.equal(getCommentOptions({ ...comment, activity: true }, null, 985, false, true).blockerCommentEnabled, false);
  assert.equal(getCommentOptions({ id: "1", creator: { id: 985 } }, null, 985, false, true).isCurrentUserCreator, true);
  assert.deepEqual(getCommentOptions(undefined, null, undefined, false, true), {
    isApple: false, isCurrentUserCreator: false, isPinned: false, blockerCommentEnabled: false,
    isBlocker: false, isStarred: false, creatorId: undefined,
  });
});

test("virtual ranges pin cached top rows or only the description without mutating input", () => {
  for (const mobile of [false, true]) {
    const indexes = getVirtualizeIndexes(mobile, 30, 0);
    const normal = [20, 21];
    assert.deepEqual(getPinnedVirtualRange(normal, true, indexes), mobile ? [0, 1, 2, 20, 21] : [0, 1, 20, 21]);
    assert.deepEqual(getPinnedVirtualRange(normal, false, indexes), [indexes.descriptionVirtualIndex, 20, 21]);
    assert.deepEqual(normal, [20, 21]);
    const alreadyPinned = [indexes.descriptionVirtualIndex, 20];
    assert.equal(getPinnedVirtualRange(alreadyPinned, false, indexes), alreadyPinned);
    assert.deepEqual(getPinnedVirtualRange([0, 1, 2], true, indexes), [0, 1, 2]);
    assert.equal(getPinnedVirtualRange(normal, false, { ...indexes, descriptionVirtualIndex: -1 }), normal);
  }
});

test("saved comment updates replace or remove only the selected visibility without mutation", () => {
  const publicSave = { id: 1, type: "Public" };
  const privateSave = { id: 2, type: "Private" };
  const replacement = { id: 3, type: "Private" };
  const comments = [{ id: "42", savedContent: [publicSave, privateSave] }, { id: "43" }];
  const before = structuredClone(comments);
  const updated = updateCommentSavedContent(comments, "42", "Private", replacement);
  assert.deepEqual(updated[0].savedContent, [publicSave, replacement]);
  assert.notEqual(updated[0], comments[0]);
  assert.notEqual(updated[0].savedContent[1], replacement);
  assert.equal(updated[1], comments[1]);
  assert.deepEqual(updateCommentSavedContent(comments, "42", "Private")[0].savedContent, [publicSave]);
  assert.deepEqual(updateCommentSavedContent(comments, "43", "Private", replacement)[1].savedContent, [replacement]);
  assert.deepEqual(updateCommentSavedContent(comments, "43", "Private")[1].savedContent, []);
  assert.deepEqual(updateCommentSavedContent(comments, "99", "Private", replacement), comments);
  assert.deepEqual(updateCommentSavedContent([], "42", "Private", replacement), []);
  assert.deepEqual(comments, before);
});
