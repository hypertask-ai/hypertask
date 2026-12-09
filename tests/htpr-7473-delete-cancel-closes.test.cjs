const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function fixture() {
  const calls = { deleted: [], navigations: [], modalToggles: 0, boardCloses: 0 };
  const useFlag = () => false;
  const navigate = (page, payload) => calls.navigations.push(payload === undefined ? page : `${page} ${payload}`);
  const kanban = () => ({
    deleteTodo: async () => {},
    updateTaskInCache: () => {},
    removeFromListWithStatus: async (sectionId, projectId, taskId, status) => calls.deleted.push([taskId, status]),
  });
  const task = { id: 101, projectId: 42, status: "Normal" };
  const context = {
    currentTask: task, currentUser: { id: 985 },
    queryClient: { refetchQueries: async () => {} },
    setCurrentTask: () => {}, navigate, onGoback: () => navigate("Back"),
    toggleDeleteModal: () => { calls.modalToggles++; },
  };
  const { useTaskDetailModalActions } = loadModule("src/app/detail/[...slug]/useTaskDetailModalActions.tsx", {
    "@/utils/api/global": { default: { deleteTaskAPI: async (id) => { calls.deleted.push([id, "Deleted"]); return task; } } },
    "@/lib/configs/taskDetail.config": { default: { taskStatus: { deleted: "Deleted" }, queryKeys: {}, toastMessages: {}, navigation: {} } },
    "@/hooks/useFlag": { useFlag },
    "@/lib/taskDetailReads": { refreshTaskDetailReadAfterWrite: () => {} },
    "@/hooks/MultiPages/useUpdateTaskInBoards": { default: kanban },
    "react-hot-toast": { default: () => {} },
    "@/lib/errors/userError": { notifyError: () => {} },
  });
  const palette = loadModule("src/hooks/MultiPages/HTC/useHTCTaskAndComments.ts", {
    "@/hooks/Task Detail/useStarAndPin": { useStarAndPin: () => ({}) },
    "@/hooks/General/useCopyURL": { default: () => ({}) },
    "next/navigation": { usePathname: () => "/detail/project-42/7" },
    "../useUpdateTaskInBoards": { default: kanban },
    "@/components/undoToast": {},
    "@tanstack/react-query": { useQueryClient: () => ({}) },
    "../Route/useHypertasksNavigate": { default: () => ({ navigate }) },
    "@/lib/constants/APIRouteConstants": {},
    "./useCreateTask": { default: () => ({}) },
    "@/hooks/General/useFollowerKanban": { default: () => ({}) },
    "../Tasks": { useRemoveParentTask: () => ({}) },
    "@/hooks/General/useProjectQuery": { useProjectQuery: () => ({}) },
    "@/hooks/useFlag": { useFlag },
    "@/lib/errors/userError": { notifyError() {} },
    "@/lib/httpClient": {},
  }).default({
    inViewObject: { taskId: 101, sectionId: 9, taskProjectId: 42 }, _currentProject: { id: 42 }, currentUser: { id: 985 },
    callbackHandler: () => {}, boardCloseHandler: () => { calls.boardCloses++; },
  });
  return { calls, detail: useTaskDetailModalActions(() => context), palette };
}

test("Cancel in the ticket page Shift+3 dialog closes it without deleting or leaving", async () => {
  const { calls, detail } = fixture();
  await detail.deleteTask(false);
  assert.equal(calls.modalToggles, 1);
  assert.deepEqual(calls.deleted, []);
  assert.deepEqual(calls.navigations, []);
});

test("Cancel in the ticket page command palette dialog closes it and stays on the ticket", async () => {
  const { calls, palette } = fixture();
  await palette.confirmDelete(false);
  assert.equal(calls.boardCloses, 1);
  assert.deepEqual(calls.deleted, []);
  assert.deepEqual(calls.navigations, []);
});

test("confirming still deletes and leaves the ticket from both dialogs", async () => {
  const hash = fixture();
  await hash.detail.deleteTask(true);
  assert.deepEqual(hash.calls.deleted, [[101, "Deleted"]]);
  assert.equal(hash.calls.modalToggles, 1);
  assert.deepEqual(hash.calls.navigations, ["Replace /project?id=42"]);

  const palette = fixture();
  await palette.palette.confirmDelete(true);
  assert.deepEqual(palette.calls.deleted, [[101, "Deleted"]]);
  assert.equal(palette.calls.boardCloses, 1);
  assert.deepEqual(palette.calls.navigations, ["Replace /project?id=42"]);
});
