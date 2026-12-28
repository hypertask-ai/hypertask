const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("archived board tickets are read through the http client", async () => {
  const calls = [];
  let query;
  loadModule("src/hooks/Homepage/useGetArchivedTasksOnBoard.ts", {
    "@tanstack/react-query": { useQuery: (options) => { query = options; return { data: undefined }; } },
    "@/lib/httpClient": { getJson: async (url) => { calls.push(url); return [{ id: 7, title: "Archived" }]; } },
  }).useGetArchivedTasksOnBoard(15, true);

  assert.equal(query.enabled, true);
  assert.deepEqual(await query.queryFn(), [{ id: 7, title: "Archived" }]);
  assert.deepEqual(calls, ["/api/tasks/getArchivedTasksByProject?projectId=15"]);
});

test("single ticket reads go through the http client", async () => {
  const calls = [];
  const { getTask } = loadModule("src/hooks/MultiPages/HTC/useCreateTask.ts", {
    "next/navigation": { useRouter: () => ({ push() {} }) },
    "@/lib/state": { useRecoilState: () => [{ id: 15, name: "board", title: "Board" }, () => {}] },
    "@/store": { currentProjectAtom: {} },
    "@/hooks/General/useCurrentUserCheckFromCookies": { default: () => ({ id: 6 }) },
    "@/lib/httpClient": { getJson: async (url) => { calls.push(url); return { id: 42, title: "Ticket" }; } },
  }).default();

  assert.deepEqual(await getTask(42), { id: 42, title: "Ticket" });
  assert.deepEqual(calls, ["/api/tasks/single?id=42"]);
});

test("sign out drops the device token through the http client", async () => {
  const calls = [];
  const { handleHardReset } = loadModule("src/hooks/MultiPages/HTC/useSignout.ts", {
    "react-hot-toast": { default: () => {} },
    "@/lib/state": { clearPersistedState: () => {}, useResetRecoilState: () => () => {} },
    "@tanstack/react-query": { useQueryClient: () => ({ clear() {} }) },
    "@/hooks/General/useFcmToken": { default: () => ({ fcmToken: "token-1" }) },
    "@/store": { showAIChatInterfaceAtom: {} },
    "@/lib/constants/utm": { ALL_UTM_COOKIE_NAMES: [] },
    "@/lib/errors/userError": { notifyError: () => {} },
    "@/lib/auth/accounts": { signOutAllAccounts: async () => true },
    "@/lib/httpClient": { deleteJson: async (url, options) => { calls.push([url, options?.signal instanceof AbortSignal]); } },
  }).useSignout(undefined, { redirectTo: null });

  assert.equal(await handleHardReset(), true);
  assert.deepEqual(calls, [["/api/users/addDevice?fcmToken=token-1", true]]);
});
