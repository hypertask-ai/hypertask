const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("HyperAI mention requests do not require a client-supplied owner", () => {
  const route = read("src/app/api/ai/hyper-mentioned/route.ts");

  assert.match(
    route,
    /ownerId: z\.coerce\.number\(\)\.int\(\)\.positive\(\)\.optional\(\)/,
  );
  assert.match(route, /select: \{ id: true, userId: true \}/);
  assert.match(route, /writableTask\.userId \?\? body\.ownerId/);
});

test("invalid HyperAI mention payloads return a short 400 response", () => {
  const route = read("src/app/api/ai/hyper-mentioned/route.ts");

  assert.match(route, /hyperMentionRequestSchema\.safeParse\(/);
  assert.match(
    route,
    /if \(!parsedBody\.success\) \{[\s\S]*?error: "Invalid HyperAI request"[\s\S]*?status: 400/,
  );
});

test("HyperAI mention clients reject missing task context without a request", () => {
  const hook = read("src/hooks/MultiPages/Tasks/useHyperMention.ts");

  assert.doesNotMatch(hook, /taskIds\[0\] \?\? -1/);
  assert.equal(
    (hook.match(/notifyError\(new Error\(MISSING_TASK_CONTEXT\), \{ action: "hyperai-reply", fallback: MISSING_TASK_CONTEXT, bucket: "user" \}\)/g) || []).length,
    2,
  );
  assert.ok(
    (hook.match(/console\.warn\(/g) || []).length >= 2,
    "both mention request paths should warn about missing task context",
  );
  assert.match(hook, /\.\.\.\(ownerId !== undefined \? \{ ownerId \} : \{\}\)/);
  assert.doesNotMatch(hook, /processedAttachments:/);
});

test("HyperAI mention clients report every failed response and network error", () => {
  const hook = read("src/hooks/MultiPages/Tasks/useHyperMention.ts");

  assert.equal((hook.match(/if \(!response\.ok\)/g) || []).length, 2);
  assert.match(hook, /notifyError\(\{ status: response\.status, response: \{ status: response\.status, data \} \}/);
  assert.match(hook, /HyperAI could not reply\. Try again\./);
  assert.equal((hook.match(/notifyError\(error, \{ action: "hyperai-reply", fallback: DEFAULT_HYPERAI_ERROR \}\)/g) || []).length, 2);
  assert.doesNotMatch(hook, /if \(response\.status === 403\)/);
});

test("HyperAI mention clients never send the masked MCP token as Bearer", () => {
  const hook = read("src/hooks/MultiPages/Tasks/useHyperMention.ts");
  const utils = read("src/lib/mcp/bearerAuth.ts");

  assert.match(utils, /export function mcpAuthorizationHeaders/);
  assert.match(hook, /mcpAuthorizationHeaders\(token\)/);
  assert.equal((hook.match(/mcpAuthorizationHeaders\(token\)/g) || []).length, 2);
  assert.doesNotMatch(
    hook,
    /\.\.\.\(token \? \{ Authorization: `Bearer \$\{token\}` \} : \{\}\)/,
  );
  assert.doesNotMatch(hook, /isUsableMcpBearerToken\(token\)\s*\?/);
});

test("comment create routes HyperAI through the composed task and project", () => {
  const save = read(
    "src/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent.ts",
  );
  const helper = read(
    "src/lib/ai/hyperMentionComposition.ts",
  );
  const uploading = read(
    "src/components/PageComponents/TaskDetail/CommentAndDescription/UploadingComment/index.tsx",
  );
  const queue = read(
    "src/components/PageComponents/TaskDetail/CommentAndDescription/UploadingComment/UploadingCommentContainer.tsx",
  );
  const hook = read("src/hooks/MultiPages/Tasks/useHyperMention.ts");

  assert.match(helper, /export function resolveHyperMentionComposition/);
  assert.match(save, /resolveHyperMentionComposition\(/);
  assert.match(save, /taskIds: mentionTaskIds/);
  assert.match(save, /composedModelSource\?: string/);
  assert.match(save, /modelSource: improveWritingSource/);
  assert.match(save, /byokProviderFlags: currentBoardBilling/);
  assert.match(save, /composedModelSource \?\?/);
  assert.match(save, /taskTitle: currentTask\?\.title/);
  assert.match(save, /composedTaskTitle \?\? currentTask\.title/);
  assert.match(uploading, /modelSource\?: string/);
  assert.match(uploading, /byokProviderFlags\?: ITeamByokApiKey\[\]/);
  assert.match(queue, /modelSource=\{comment\.modelSource\}/);
  assert.match(queue, /byokProviderFlags=\{comment\.byokProviderFlags\}/);
  assert.match(queue, /taskTitle=\{comment\.taskTitle\}/);
  assert.match(
    hook,
    /byokProviderFlags:\s*\n\s*byokProviderFlags \?\?/,
  );
});
