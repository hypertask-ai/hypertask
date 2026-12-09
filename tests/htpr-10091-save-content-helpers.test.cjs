const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const helpers = loadModule("src/hooks/Task Detail/CommentAndDescriptionHooks/saveContentHelpers.ts");

test("description attachments retain measured sizes, ordering and task ownership", () => {
  const files = [{ id: 7, name: "old", source: "/old", type: "text/plain", fileSize: "0" }, { name: "new", source: "/new", type: "image/png", size: 12 }];
  const result = helpers.buildDescriptionAttachments(files, 42, "description-42", 123);
  assert.deepEqual(result.AttachmentUrls.map(row => [row.title, row.fileSize, row.TaskId]), [["new", 12, 42], ["old", 0, 42]]);
  assert.deepEqual(result.AttachmentObjectsToPush.map(row => [row.fileName, row.fileSize, row.descriptionId, row.createdAt]), [["new", "12", "description-42", 123], ["old", "0", "description-42", 123]]);
  assert.deepEqual(helpers.buildDescriptionAttachments(undefined, 42, "d", 123), { AttachmentUrls: [], AttachmentObjectsToPush: [] });
});

test("comment attachments preserve unknown sizes and serialize only saved fields", () => {
  const result = helpers.buildCommentAttachment({ name: "file", source: "/file", type: "text/plain" }, 3, 9, 42, 123);
  assert.deepEqual(result.urlToAdd, { TaskId: 42, urlString: "/file", Attachment: true, title: "file", attachmentType: "text/plain", fileSize: undefined });
  assert.deepEqual(result.attachment, { id: 3, createdAt: 123, fileType: "text/plain", fileSource: "/file", fileName: "file", fileSize: null, commentId: 9, taskId: 42 });
  assert.deepEqual(helpers.savedCommentAttachmentFields([result.attachment]), [{ fileType: "text/plain", fileSource: "/file", fileName: "file", fileSize: null }]);
});

test("mention helpers retain task order and the first mention per user", () => {
  assert.deepEqual(helpers.saveContentTaskIds({ id: 42, parentTask: { id: 1 }, subTasks: [{ id: 2 }], relatedFromTasks: [{ targetTask: { id: 3 } }, {}], relatedToTasks: [{ sourceTask: { id: 2 } }] }), [42, 1, 2, 3, 2]);
  const first = { userId: 1, currentTaskId: 42 };
  assert.deepEqual(helpers.uniqueSaveContentFollowers([first, { userId: 1, currentTaskId: 9 }, { userId: 2, currentTaskId: 42 }]), [first, { userId: 2, currentTaskId: 42 }]);
});

test("navigation preserves inbox context with and without moving to the next task", () => {
  assert.deepEqual(helpers.saveContentNavigation(true, true, "inbox", false, "Archive"), { archiveNotification: true, shouldNavigate: true, remindMe: false, force: "forceNavigate", inboxFlow: "inbox", markAsDone: false, taskStatus: "Archive" });
  assert.deepEqual(helpers.saveContentNavigation(false, false, undefined, undefined, "Normal"), { archiveNotification: false, shouldNavigate: false, remindMe: undefined, force: undefined, inboxFlow: undefined, markAsDone: undefined, taskStatus: "Normal" });
});

test("comment builders keep the description update shape and the per-user stack map", () => {
  const user = { id: 5, displayName: "Val", photoURL: "photo" };
  const update = helpers.descriptionUpdateCommentEntry({ id: "c1", seen: [5] }, 42, user);
  assert.deepEqual([update.text, update.taskId, update.creator, update.activity.data.fromUserId], ["", 42, { displayName: "Val", photoURL: "photo", id: 5 }, 5]);
  assert.ok(update.createdAt instanceof Date);
  assert.deepEqual(helpers.createdCommentEntry({ id: "c2" }, "html", user, [{ fileName: "f" }]), { id: "c2", text: "html", creator: { displayName: "Val", photoURL: "photo", id: 5 }, attachments: [{ fileName: "f" }] });
  assert.deepEqual(helpers.commentStackMap([{ id: 1, seen: [5] }, { id: 2, seen: [] }, { id: 3 }], 5, "stack"), { 0: "stack", 1: false });
});

test("comment update payload serializes attachments only when they are being replaced", () => {
  const attachment = { fileType: "text/plain", fileSource: "/f", fileName: "f", fileSize: "1", id: 9 };
  assert.deepEqual(helpers.commentUpdatePayload("html", { id: 5 }, "c1", 42, [attachment], true), { text: "html", creatorId: 5, commentId: "c1", taskId: 42, attachments: [{ fileType: "text/plain", fileSource: "/f", fileName: "f", fileSize: "1" }], replaceAttachments: true });
  assert.deepEqual(helpers.commentUpdatePayload("html", {}, "c1", 42, [attachment], false).attachments, undefined);
});

test("embed titles, anchor urls and agent mentions keep the saved shapes", () => {
  assert.equal(helpers.embedUrlTitle("https://www.figma.com/embed?embed_title=Design%20One"), "Figma Embed: Design One");
  assert.equal(helpers.embedUrlTitle("https://www.loom.com/embed/abc?x=1"), "Loom Recording: abc");
  assert.equal(helpers.embedUrlTitle("https://www.youtube.com/embed/v?si=id-1"), "YouTube Video: id");
  assert.equal(helpers.embedUrlTitle("https://example.com/x"), "Embedded Content");
  assert.equal(helpers.embedUrlTitle("not a url"), "Embedded Content");
  assert.deepEqual(helpers.collectAnchorUrls([{ getAttribute: () => "/x", innerText: "X" }, { getAttribute: () => null, innerText: "" }]), [{ url: "/x", title: "X" }]);
  const doc = { querySelectorAll: () => [{ getAttribute: () => "agent-7" }, { getAttribute: () => "agent-7" }, { getAttribute: () => "agent-8" }, { getAttribute: () => "task-9" }, { getAttribute: () => null }] };
  assert.deepEqual(helpers.agentMentionIds(doc, 42), ["7", "8"]);
  assert.deepEqual(helpers.agentMentionIds(doc, undefined), []);
});
