const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule, findElement } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-11143-file-delete-client";
const quiet = { log() {}, error() {}, warn() {} };

for (const enabled of [true, false]) {
  test(`removing an AI instruction file sends one matching delete request with the flag ${enabled ? "on" : "off"}`, async () => {
    const calls = [];
    const outcomes = [];
    const FileList = () => null;
    const project = { id: 15 };
    const file = { id: 42, fileSource: "https://files.example.com/a b.pdf?x=1&y=2" };
    const Container = loadModule("src/components/Modals/AICustomPrompt/AiCustomInstructionsFileContainer.tsx", {
      react: { useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}] },
      "./FileList": { FileList },
      "./FileUploader": { FileUploader: () => null },
      "@/lib/state": { useRecoilState: () => [project, () => {}] },
      "@/store": {},
      "@/hooks/useFlag": { useFlag: (key) => { assert.equal(key, FLAG); return enabled; } },
      "@/lib/flags/keys": { HTPR_11143_FILE_DELETE_CLIENT_FLAG: FLAG },
      "@/lib/contexts/Multipages/customAiInstructionContext": { useCustomAiInstructions: () => ({ setLoading() {} }) },
      "@/lib/errors/userError": { notifyError() {} },
      "@/lib/constants": { default: { deleteFromRagAPI: "/ai/custom-instructions/delete-file-by-source" } },
      "react-hot-toast": { default: { promise: (request, messages) => outcomes.push(request.then(messages.success, messages.error)) } },
    }, { globals: { console: quiet, fetch: async (url, init) => { calls.push({ url, init }); return new Response("{}"); } } }).default;
    findElement(Container({ RAGFiles: [file] }), FileList).props.onRemove(42);
    assert.deepEqual(await Promise.all(outcomes), ["Successfully Deleted the file!"]);
    assert.equal(calls.length, 1);
    const [{ url, init }] = calls;
    const sent = new URL(url, "https://app.example.com");
    assert.equal(init.method, "DELETE");
    assert.equal(init.body, undefined);
    assert.equal(sent.pathname, "/api/ai/custom-instructions/delete-file-by-source");
    assert.deepEqual(Object.fromEntries(sent.searchParams), { fileIdToRemove: "42", projectId: "15", sourceUrl: file.fileSource });
    assert.equal(init.signal instanceof AbortSignal, enabled);
  });
}
