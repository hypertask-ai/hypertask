#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const MAX_LINES = 800;

export const STATIC_DATA = new Set(["src/lib/constants/emojiData.ts"]);

export const LEGACY_MAX_LINES = {
  "src/app/[...boardURL]/LandingPage.tsx": 1425,
  "src/app/api/agents/[agentId]/route.ts": 860,
  "src/app/api/ai/_lib/aiFunding.ts": 993,
  "src/app/api/ai/_lib/byokKeys.ts": 1050,
  "src/app/api/ai/_lib/editorAi.ts": 1239,
  "src/app/api/ai/_lib/modelProvider.ts": 1310,
  "src/app/api/ai/_lib/sharedAllowance.ts": 1499,
  "src/app/api/webhooks/github/route.ts": 963,
  "src/app/chat/Chat.tsx": 886,
  "src/app/inbox/Inbox.tsx": 1281,
  "src/app/my-tasks/MyTasks.tsx": 1171,
  "src/app/time/TimeComp.tsx": 1400,
  "src/components/AI_CHAT/AI_Tiptap_Container.tsx": 873,
  "src/components/AI_CHAT/ChatHeader.tsx": 985,
  "src/components/Global/ModelSelectorDropdown.tsx": 1062,
  "src/components/Modals/Settings/ApiKeysSection.tsx": 868,
  "src/components/Modals/commands/HTC/AllCommands.ts": 1494,
  "src/components/Modals/commands/HTC/commands.tsx": 964,
  "src/components/Modals/commands/manageColumn.tsx": 1037,
  "src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx": 1105,
  "src/components/PageComponents/Kanban/KanbanTaskComponents/task.tsx": 992,
  "src/components/PageComponents/TaskDetail/AI Task Writer/AITaskWriterContainer.tsx": 1158,
  "src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskInfo.tsx": 1287,
  "src/components/ProviderGlobal/GloablProviders.tsx": 1437,
  "src/components/RTE/Components/AudioButton.tsx": 1003,
  "src/components/RTE/Components/InlineDraftAiFloat.tsx": 1495,
  "src/components/RTE/TiptapCreateTaskModal.tsx": 1310,
  "src/components/commandDispatcher.ts": 1050,
  "src/components/notifications/inboxSplit/index.tsx": 1287,
  "src/components/sidebars/leftSidebar.tsx": 975,
  "src/hooks/Calendar/useCalendarView.ts": 1246,
  "src/hooks/General/tutorialSteps.ts": 1069,
  "src/hooks/General/useScenes.ts": 1092,
  "src/hooks/MultiPages/Tasks/useCreateTaskModalStates.ts": 1020,
  "src/hooks/MultiPages/useUpdateTaskInBoards.tsx": 810,
  "src/hooks/Task Detail/CommentAndDescriptionHooks/useCommentAndDescriptions.ts": 941,
  "src/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent.ts": 1160,
  "src/hooks/Task Detail/useTaskDetailGlobalStates.ts": 877,
  "src/lib/agentRuns/service.ts": 929,
  "src/lib/ai/prompts/definitions.ts": 1441,
  "src/lib/aiModelOptions.ts": 948,
  "src/lib/contexts/TaskDetail/AITaskWriterContext.tsx": 802,
  "src/lib/mcp-server/lib/services/task.service.ts": 1186,
  "src/lib/mcp/operations/comments/operation.ts": 1270,
  "src/lib/mcp/operations/tasks/operation.ts": 949,
  "src/lib/productionSmoke/coreActions.ts": 948,
  "src/lib/slack/actions.ts": 900,
  "src/models/model.ts": 1268,
  "src/store/index.ts": 825,
  "src/utils/controllers/assignees/assign.ts": 1240,
  "src/utils/controllers/stripe/createAuthorizedCheckoutSession.ts": 829,
  "src/utils/controllers/taskDetail/load.ts": 820,
  "src/utils/controllers/tasks/single.ts": 1093,
  "src/utils/controllers/turbopuffer/turbopufferHelper.ts": 1499,
  "src/utils/helperFunctions/helperFunctions.ts": 931,
  "src/utils/queryIndexedDbPersister.ts": 821,
};

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

export function countLines(text) {
  if (text.length === 0) return 0;
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}

export function evaluateSizes(entries) {
  const linesByFile = new Map(entries.map(({ file, lines }) => [file, lines]));
  const violations = [];

  for (const { file, lines } of entries) {
    const limit = LEGACY_MAX_LINES[file] ?? MAX_LINES;
    if (lines > limit) violations.push({ file, lines, limit });
  }

  for (const [file, limit] of Object.entries(LEGACY_MAX_LINES)) {
    const lines = linesByFile.get(file);
    if (lines === undefined || lines <= MAX_LINES || limit <= MAX_LINES) {
      violations.push({ file, lines: lines ?? 0, limit: MAX_LINES, stale: true });
    }
  }

  return violations.sort((a, b) => b.lines - a.lines);
}

export function findOversized(root = process.cwd()) {
  const files = execFileSync("git", ["ls-files", "-z", "src"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => SOURCE.test(file) && !STATIC_DATA.has(file));

  return evaluateSizes(
    files.map((file) => ({
      file,
      lines: countLines(readFileSync(`${root}/${file}`, "utf8")),
    })),
  );
}

function describe({ file, lines, limit, stale }) {
  if (stale) return `- ${file}: stale LEGACY_MAX_LINES entry, drop it (limit is ${MAX_LINES})`;
  if (limit === MAX_LINES) return `- ${file}: ${lines} lines, ceiling ${MAX_LINES}`;
  return `- ${file}: ${lines} lines, frozen at ${limit}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const oversized = findOversized();
  if (oversized.length > 0) {
    console.error(`Source files over their line ceiling, or stale LEGACY_MAX_LINES entries:`);
    for (const violation of oversized) console.error(describe(violation));
    process.exit(1);
  }
  const legacy = Object.keys(LEGACY_MAX_LINES).length;
  console.log(`file size ok: no source file under src/ is over ${MAX_LINES} lines, ${legacy} legacy files hold frozen ceilings`);
}
