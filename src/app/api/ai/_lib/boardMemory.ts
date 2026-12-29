import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import {
  resolveAiModel as resolveLegacyAiModel,
  configureAiModelUsage,
  aiUsageProviderForCredential,
  gatewayProviderOptionsForModel,
  type AiGatewayTags,
} from "@/app/api/ai/_lib/modelProvider";
import { defaultModelKeyFor } from "@/lib/aiModelOptions";
import {
  getAiDefaultModelContext,
  resolveAutomaticAiModel,
  getByokOrTeamGatewayApiKeyForProvider,
} from "@/app/api/ai/_lib/byokKeys";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { generateText, Output } from "ai";
import { z } from "zod";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import type { Project, User } from "@prisma/client";

import {
  assertProjectAccess,
  ProjectAccessError,
} from "@/app/api/ai/_lib/customInstructions";
import {
  BOARD_MEMORY_CONFIG_FILE_TYPE,
  BOARD_MEMORY_CONFIG_SOURCE,
  BOARD_MEMORY_FILE_TYPE,
  BOARD_MEMORY_MAX_FACT_LENGTH,
  BOARD_MEMORY_MAX_FACTS_PER_BOARD,
  BOARD_MEMORY_MAX_FACTS_PER_SIGNAL,
  boardMemorySourceForFact,
  isBoardMemoryFactRow,
  isBoardMemoryFactSource,
  normalizeLearnedMemoryFacts,
} from "@/app/api/ai/_lib/boardMemoryContract";
import type { TaskWriterFieldDiffSignal } from "@/app/api/ai/_lib/taskWriterFieldDiff";
import {
  BoardMemoryBusyError,
  bumpBoardMemoryRevision,
  claimBoardMemorySignal,
  completeBoardMemorySignalClaim,
  getBoardMemoryRevision,
  releaseBoardMemorySignalClaim,
  withBoardMemoryLock,
} from "@/app/api/ai/_lib/boardMemoryGuards";
import {
  buildCustomInstructionFileRows,
  deleteCustomInstructionFileInTurbopuffer,
  listCustomInstructionFileRows,
  upsertCustomInstructionFileRowsToTurbopuffer,
} from "@/utils/controllers/turbopuffer/turbopufferHelper";

type BoardMemoryUserId = UserId | User["id"];
type BoardMemoryProjectId = ProjectId | Project["id"];

const BOARD_MEMORY_MODEL = "gpt-6-luna";
export { ProjectAccessError as BoardMemoryProjectAccessError };
const learnedFactsSchema = z.object({
  facts: z
    .array(z.string().trim().min(1).max(BOARD_MEMORY_MAX_FACT_LENGTH))
    .max(BOARD_MEMORY_MAX_FACTS_PER_SIGNAL),
});

export type BoardMemorySignal =
  | {
      type: "task_writer_correction";
      originalText: string;
      correctionText: string;
    }
  | {
      type: "edited_ai_title";
      originalText: string;
      correctedText: string;
    }
  | TaskWriterFieldDiffSignal;

export type BoardMemoryEntry = {
  content: string;
  createdAt: string;
  source: string;
};

export async function getBoardMemoryState(userId: BoardMemoryUserId, projectId: BoardMemoryProjectId) {
  await assertProjectAccess(userId as UserId, projectId as ProjectId);
  return loadBoardMemoryState(projectId);
}

async function loadBoardMemoryState(projectId: BoardMemoryProjectId) {
  const configRows = await listCustomInstructionFileRows({
    projectId,
    fileType: BOARD_MEMORY_CONFIG_FILE_TYPE,
    topK: 1,
  });
  const enabled = configRows.some(
    (row) => row.source === BOARD_MEMORY_CONFIG_SOURCE,
  );
  if (!enabled) return { enabled: false, memories: [] as BoardMemoryEntry[] };

  const memoryRows = await listCustomInstructionFileRows({
    projectId,
    fileType: BOARD_MEMORY_FILE_TYPE,
    topK: BOARD_MEMORY_MAX_FACTS_PER_BOARD,
  });

  return {
    enabled: true,
    memories: memoryRows
      .filter((row) => row.chunkIndex === 0 && isBoardMemoryFactRow(row))
      .map<BoardMemoryEntry>((row) => ({
        content: row.content,
        createdAt: row.updatedAt,
        source: row.source,
      })),
  };
}

export async function setBoardMemoryEnabled(args: {
  enabled: boolean;
  projectId: BoardMemoryProjectId;
  userId: BoardMemoryUserId;
}) {
  const project = await assertProjectAccess(args.userId as UserId, args.projectId as ProjectId);
  return withBoardMemoryLock(project.id, async (lease) => {
    await bumpBoardMemoryRevision(project.id);
    if (!args.enabled) {
      await lease.assertCurrent();
      await deleteCustomInstructionFileInTurbopuffer({
        projectId: project.id,
        source: BOARD_MEMORY_CONFIG_SOURCE,
      });
      return { enabled: false };
    }

    const rows = buildCustomInstructionFileRows({
      projectId: project.id,
      teamId: project.teamId ?? "",
      source: BOARD_MEMORY_CONFIG_SOURCE,
      fileName: "Board memory configuration",
      fileType: BOARD_MEMORY_CONFIG_FILE_TYPE,
      content: "enabled",
    });
    await writeBoardMemoryRows(rows, lease.assertCurrent);
    return { enabled: true };
  });
}

export async function deleteBoardMemory(args: {
  projectId: BoardMemoryProjectId;
  source: string;
  userId: BoardMemoryUserId;
}) {
  await assertProjectAccess(args.userId as UserId, args.projectId as ProjectId);
  if (!isBoardMemoryFactSource(args.source)) {
    throw new Error("Invalid board memory source");
  }

  return withBoardMemoryLock(args.projectId, async (lease) => {
    await bumpBoardMemoryRevision(args.projectId);
    await lease.assertCurrent();
    await deleteCustomInstructionFileInTurbopuffer({
      projectId: args.projectId,
      source: args.source,
    });
    return { success: true };
  });
}

export async function saveBoardMemoryRule(args: {
  userId: BoardMemoryUserId;
  projectId: BoardMemoryProjectId;
  rule: string;
}) {
  const project = await assertProjectAccess(args.userId as UserId, args.projectId as ProjectId);
  const rule = args.rule.replace(/\s+/g, " ").trim();
  if (!rule || rule.length > BOARD_MEMORY_MAX_FACT_LENGTH) {
    throw new Error("That rule is too long to save as a board memory.");
  }
  const state = await loadBoardMemoryState(project.id);
  if (!state.enabled) {
    throw new Error("Board memory is off for this board. Turn it on in Settings, then save the rule.");
  }
  if (state.memories.length >= BOARD_MEMORY_MAX_FACTS_PER_BOARD) {
    throw new Error("This board already has the maximum number of memory rules.");
  }
  const [fact] = normalizeLearnedMemoryFacts(
    [rule],
    state.memories.map((memory) => memory.content),
  );
  if (!fact) throw new Error("That rule is already saved on this board.");

  return withBoardMemoryLock(project.id, async (lease) => {
    await bumpBoardMemoryRevision(project.id);
    await lease.assertCurrent();
    const rows = buildCustomInstructionFileRows({
      projectId: project.id,
      teamId: project.teamId ?? "",
      source: boardMemorySourceForFact(fact),
      fileName: "Board memory",
      fileType: BOARD_MEMORY_FILE_TYPE,
      content: fact,
    });
    await writeBoardMemoryRows(rows, lease.assertCurrent);
    return { rule: fact };
  });
}

export async function learnBoardMemoryFromSignal(args: {
  projectId: BoardMemoryProjectId;
  signal: BoardMemorySignal;
  userId: BoardMemoryUserId;
}) {
  const project = await assertProjectAccess(args.userId as UserId, args.projectId as ProjectId);
  const revisionBeforeInference = await getBoardMemoryRevision(project.id);
  const state = await loadBoardMemoryState(project.id);
  if ((await getBoardMemoryRevision(project.id)) !== revisionBeforeInference) {
    throw new BoardMemoryBusyError();
  }
  if (!state.enabled) {
    return { enabled: false, learned: [] as string[] };
  }
  if (state.memories.length >= BOARD_MEMORY_MAX_FACTS_PER_BOARD) {
    return { enabled: true, learned: [] as string[] };
  }
  const signalClaim = await claimBoardMemorySignal(args);
  if (signalClaim.status === "duplicate") {
    return { enabled: true, learned: [] as string[] };
  }
  try {
    const defaultContext = typeof getAiDefaultModelContext === "function" ? await getAiDefaultModelContext({ projectId: project.id as ProjectId, userId: args.userId as UserId }) : { haiku55Enabled: false, byok: undefined };
    if ("anthropicDisabled" in defaultContext && defaultContext.anthropicDisabled) return { enabled: true, learned: [] as string[] };
    const useHaiku = defaultModelKeyFor(defaultContext, BOARD_MEMORY_MODEL) === "claude-haiku-5-5";
    const provider = useHaiku ? defaultContext.byok?.provider === "openrouter" ? "openrouter" : "claude" : "openai";
    const gatewayApiKey = (useHaiku ? defaultContext.byok?.credential : undefined) ?? await getByokOrTeamGatewayApiKeyForProvider(
      provider,
      undefined,
      { projectId: project.id as ProjectId, userId: args.userId as UserId },
    );
    const model = defaultContext.haiku55Enabled ? resolveAutomaticAiModel(provider, useHaiku ? provider === "openrouter" ? "anthropic/claude-haiku-5.5" : "claude-haiku-5-5" : BOARD_MEMORY_MODEL, gatewayApiKey, { haiku55Enabled: defaultContext.haiku55Enabled, lookup: { projectId: project.id as ProjectId, userId: args.userId as UserId }, feature: "custom-instructions" }) : resolveLegacyAiModel("openai", BOARD_MEMORY_MODEL, gatewayApiKey);
    const gatewayTags: AiGatewayTags = {
      projectId: project.id as ProjectId,
      teamId: project.teamId as TeamId | null ?? "" as TeamId,
      userId: args.userId as UserId,
    };
    configureAiModelUsage(model, {
      userId: args.userId as UserId,
      teamId: project.teamId as TeamId | null,
      projectId: project.id as ProjectId,
      provider: aiUsageProviderForCredential(provider, gatewayApiKey),
      feature: "custom-instructions",
    });
    const result = await generateText({
      experimental_download: downloadWithoutBrotli,
      model,
      output: Output.object({ schema: learnedFactsSchema }),
      maxRetries: 2,
      maxOutputTokens: 500,
      providerOptions: gatewayProviderOptionsForModel(
        model,
        "custom-instructions",
        gatewayTags,
      ),
      system: renderPrompt("board-memory-system-1", (BOARD_MEMORY_MAX_FACTS_PER_SIGNAL)),
      prompt: JSON.stringify({
        existingMemories: state.memories.map((memory) => memory.content),
        signal: args.signal,
      }),
    });

    const learnedResult = await withBoardMemoryLock(
      project.id,
      async (lease) => {
        const [latestState, currentRevision] = await Promise.all([
          loadBoardMemoryState(project.id),
          getBoardMemoryRevision(project.id),
        ]);
        if (currentRevision !== revisionBeforeInference) {
          throw new BoardMemoryBusyError();
        }
        if (!latestState.enabled) {
          return { enabled: false, learned: [] as string[] };
        }

        const facts = normalizeLearnedMemoryFacts(
          result.output.facts,
          latestState.memories.map((memory) => memory.content),
        ).slice(
          0,
          BOARD_MEMORY_MAX_FACTS_PER_BOARD - latestState.memories.length,
        );
        if (facts.length === 0) {
          return { enabled: true, learned: facts };
        }

        const rows = facts.flatMap((fact) =>
          buildCustomInstructionFileRows({
            projectId: project.id,
            teamId: project.teamId ?? "",
            source: boardMemorySourceForFact(fact),
            fileName: "Board memory",
            fileType: BOARD_MEMORY_FILE_TYPE,
            content: fact,
          }),
        );
        await writeBoardMemoryRows(rows, lease.assertCurrent);
        return { enabled: true, learned: facts };
      },
    );
    await completeBoardMemorySignalClaim(args, signalClaim.token);
    return learnedResult;
  } catch (error) {
    await releaseBoardMemorySignalClaim(args, signalClaim.token);
    throw error;
  }
}

async function writeBoardMemoryRows(
  rows: ReturnType<typeof buildCustomInstructionFileRows>,
  beforeWrite?: () => Promise<void>,
) {
  const response = await upsertCustomInstructionFileRowsToTurbopuffer(rows, {
    beforeWrite,
  });
  if (!response) {
    throw new Error("Board memory storage is unavailable");
  }
}
