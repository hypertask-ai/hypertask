const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const Module = require("node:module");

const root = path.resolve(__dirname, "..");

function loadHook({ calls }) {
  const file = "src/hooks/Homepage/Views/useKanbanViews.ts";
  const filename = path.join(root, file);
  const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const projectView = { id: "pv", projectId: 15, allViews: [], user_project_views: [] };
  const queryClient = {
    invalidateQueries: async (options) => { calls.push(["invalidate", options]); },
    refetchQueries: async (options) => { calls.push(["refetch", options]); },
  };
  const mocks = {
    "@tanstack/react-query": { useQueryClient: () => queryClient },
    "@/lib/httpClient": { deleteJson: async () => projectView },
    "react-hot-toast": { __esModule: true, default: {} },
    "@/lib/clientCookies": {},
    "next/navigation": { useRouter: () => ({ replace() {} }) },
    "@/lib/state": {
      useRecoilState: () => [undefined, () => {}],
      useRecoilValue: () => ({}),
      useSetRecoilState: () => () => {},
    },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/hooks/MultiPages/useUpdateTaskInBoards": {
      __esModule: true,
      default: () => ({
        getProjectIdxAndAllData: () => ({}),
        updateProjectView: () => { calls.push(["patch"]); },
      }),
    },
    "@/lib/boardSync/reconcileActiveBoardQuery": {
      reconcileActiveBoardQuery: async (client, projectId) => {
        await client.invalidateQueries({
          predicate: (query) => query.queryKey[0] === "boardTasks" && query.queryKey[2] === projectId,
        });
        await client.refetchQueries({ queryKey: ["projectsAll"] });
      },
    },
    "@/lib/constants/APIRouteConstants": { deleteRenameViewAPIRoute: "/api/del" },
    "@/utils/helperFunctions/Views/ProjectViewState": {
      isProjectViewResponseForBoard: () => true,
    },
  };
  const loaded = new Module(filename);
  loaded.filename = filename;
  loaded.require = (request) => {
    if (Object.hasOwn(mocks, request)) return mocks[request];
    if (request.startsWith("@/") || request.startsWith(".")) {
      return new Proxy({}, { get: (_t, name) => (name === "__esModule" ? true : () => ({})) });
    }
    return require(request);
  };
  loaded._compile(js, filename);
  return loaded.exports.default;
}

async function deleteAfterBuiltinVisit() {
  const calls = [];
  const useKanbanViews = loadHook({ calls });
  const project = { id: 15, project_view: { user_project_views: [{ appliedView: { id: "other" } }] } };
  const { deleteView } = useKanbanViews(project);
  await deleteView("saved", 15);
  await new Promise((resolve) => setImmediate(resolve));
  return calls;
}

test("delete expires this board's cached boardTasks before refetching projectsAll", async () => {
  const calls = await deleteAfterBuiltinVisit();
  const kinds = calls.map((call) => call[0]);
  assert.deepEqual(kinds, ["patch", "invalidate", "refetch"]);
  const { predicate } = calls[1][1];
  assert.equal(predicate({ queryKey: ["boardTasks", 6, 15] }), true);
  assert.equal(predicate({ queryKey: ["boardTasks", 6, 16] }), false);
  assert.equal(predicate({ queryKey: ["projectsAll"] }), false);
  assert.deepEqual(calls[2][1], { queryKey: ["projectsAll"] });
});
