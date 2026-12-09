const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./helpers/create-view-context.cjs");
const defaults = { assignees: [{ id: 4 }], tags: [{ id: "label" }], priority: { priority_index: 2 }, estimate: { estimate_index: 3 } };
const helpers = load("src/hooks/MultiPages/Tasks/createTaskModalStateHelpers.ts", {
  "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveFiltersFromProject: project => project?.filters },
  "@/utils/helperFunctions/Views/NewTaskViewDefaults": { getNewTaskViewDefaults: filters => filters ?? { assignees: [] } },
  "@/lib/createTaskFormDate": { normalizeCreateTaskFormDate: value => value },
});

test("modal helpers preserve defaults, draft ownership and save payloads", () => {
  const project = { id: 15, filters: defaults };
  const form = helpers.createDefaultFormValues({}, project);
  assert.deepEqual(form, { title: "", description: "<p></p>", assignees: defaults.assignees, attachments: [], status: undefined, priority: defaults.priority, estimate: defaults.estimate, dueDate: undefined, startDate: undefined, tags: defaults.tags, currentProject: project });
  assert.deepEqual(helpers.createDefaultFormValues({ column_payload: { projectId: 16 } }, project).assignees, []);
  const copy = helpers.copyOpeningViewDefaults(form);
  assert.notEqual(copy.assignees, form.assignees);
  assert.notEqual(copy.tags, form.tags);
  assert.equal(helpers.hasFormChanges(form, copy, form), false);
  assert.equal(helpers.hasFormChanges({ ...form, title: "Draft" }, copy, form), true);
  assert.deepEqual(helpers.getDefaultViewFieldOwnership({ column_payload: { assignees: [] } }), { assignees: true, priority: false, estimate: false, tags: false });
  assert.deepEqual(helpers.getProjectViewFields({ current: form }, { current: { assignees: true } }, true, { assignees: [], priority: undefined, estimate: undefined }), { assignees: defaults.assignees, priority: undefined, estimate: undefined });
  assert.equal(helpers.canShowGuestWriterIntro({}), true);
  assert.equal(helpers.canShowGuestWriterIntro({ duplicate: {} }), false);
  assert.equal(helpers.descriptionText("<p> A </p><p>B</p>"), "A B");
  const url = { url: "inline" };
  const attachment = { url: "file" };
  const processed = helpers.buildProcessedPayload({ html: "Body", urls: [url], relations: [7] }, [attachment]);
  assert.deepEqual(processed, { description: "Body", urlsToAdd: [url, attachment], relationsToAdd: [7] });
  assert.notEqual(processed.urlsToAdd[0], url);
  assert.equal(processed.urlsToAdd[1], attachment);
  const parent = { id: 10 };
  const comment = { task: { id: 11 }, commentIndex: 2 };
  const payload = helpers.buildCreateTaskPayload(form, 6, processed, "Override", parent, comment);
  assert.deepEqual(payload, { userId: 6, projectId: 15, projectIdentifier: "TASK", title: "Override", ranking: undefined, sectionId: undefined, section_title: undefined, priority: defaults.priority, estimate: defaults.estimate, dueDate: undefined, startDate: undefined, tags: defaults.tags, parentTask: parent, assignees: defaults.assignees, createTaskFromComment: comment, ...processed });
  assert.equal(helpers.buildCreateTaskPayload({ ...form, title: "Typed", currentProject: { id: 15, uniqueIdentifier: "HT" } }, 6, processed).title, "Typed");
  assert.equal(helpers.buildCreateTaskPayload(form, 6, processed, "").title, "");
  const followers = { PostFollowerBody: [{ userId: 4, name: "first" }, { userId: 4, name: "second" }, { userId: 8 }] };
  assert.deepEqual(helpers.buildFollowerPayloads(followers, { id: 20 }), [{ userId: 4, name: "first", currentTaskId: 20 }, { userId: 8, currentTaskId: 20 }]);
  assert.equal(followers.PostFollowerBody[0].currentTaskId, undefined);
});
