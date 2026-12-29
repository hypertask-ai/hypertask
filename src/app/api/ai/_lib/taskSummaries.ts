import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import {
  resolveAiModel as resolveLegacyAiModel,
  configureAiModelUsage,
  providerOptionsForAiModel,
  aiUsageProviderForCredential,
  type AiGatewayTags,
} from "@/app/api/ai/_lib/modelProvider";
import { getAiDefaultModelContext, resolveAutomaticAiModel , getTeamGatewayApiKey } from "@/app/api/ai/_lib/byokKeys";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { generateText, NoObjectGeneratedError, Output } from "ai";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { scheduleJobById } from "@/lib/qstash";
import { getRedis } from "@/lib/redis";
import {
  convertHtmlToText,
  isSessionNoise,
} from "@/app/api/ai/_lib/taskContent";
import {
  redactSharedPrivateWaitingActivities,
  scrubStoredTaskSummary,
} from "@/lib/tasks/redactWaitingActivities";
import {
  resolveSystemModel,
  type SystemModel,
} from "@/app/api/ai/_lib/systemModelLadder";
import {
  clearTaskSummaryStaleMarker,
  readTaskSummaryStaleMarker,
} from "@/app/api/ai/_lib/taskSummaryFreshness";
import type { UserId, AgentId, TeamId, ProjectId, TaskId } from "@/lib/ids";

const MAX_COMMENT_SOURCES = 200;
const SUMMARY_GENERATION_TIMEOUT_MS = 4 * 60 * 1000;
const SUMMARY_LOCK_TTL_SECONDS = 10 * 60;
const SUMMARY_PROMPT_VERSION = "task-summary-v2-one-call-2026-08-08";
const SUMMARY_FINGERPRINT_MARKER = "hypertask-summary-fingerprint";
const SUMMARY_RETRY_PATH = "/api/queues/FAST/generateSummaryQueue";

const summaryLockKey = (taskId: TaskId) => `ai-summary:lock:${taskId}`;

type SummaryRedis = Awaited<ReturnType<typeof getRedis>>;
type SummaryLease = {
  redis: SummaryRedis;
  key: string;
  token: string;
};

export class SummaryRetryableError extends Error {
  override cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = "SummaryRetryableError";
    this.cause = cause;
  }
}

export class SummaryRetrySchedulingError extends SummaryRetryableError {
  constructor(taskId: TaskId, cause: unknown) {
    super(`Could not schedule a retry for busy task ${taskId} summary`, cause);
    this.name = "SummaryRetrySchedulingError";
  }
}

export class SummaryGenerationTimeoutError extends SummaryRetryableError {
  constructor(taskId: TaskId, cause: unknown) {
    super(`Task ${taskId} summary generation timed out`, cause);
    this.name = "SummaryGenerationTimeoutError";
  }
}

export class SummaryConcurrencyUnavailableError extends SummaryRetryableError {
  constructor(taskId: TaskId, cause: unknown) {
    super(`Summary concurrency guard is unavailable for task ${taskId}`, cause);
    this.name = "SummaryConcurrencyUnavailableError";
  }
}

const taskSummaryResultSchema = z.object({
  summary: z.string().describe("The task briefing in the required markdown format."),
  descriptionGoodEnough: z
    .boolean()
    .describe(
      "True only when the task description is detailed, current, actionable, and complements the comments."
    ),
});

type SummarySource = {
  index: number;
  creator: string;
  createdAt: string;
  text: string;
};

export async function generateAndStoreTaskSummary(
  taskId: TaskId,
  options: { force?: boolean; agentId?: AgentId | null } = {},
) {
  const lease = await acquireSummaryLease(taskId);
  if (lease === "busy") {
    await scheduleSummaryRetry(taskId, options.agentId);
    return null;
  }

  let releaseLease = true;
  try {
    return await generateAndStoreTaskSummaryWithLease(
      taskId,
      options,
    );
  } catch (error) {
    if (error instanceof SummaryGenerationTimeoutError) {
      releaseLease = false;
      console.warn("[taskSummaries] Retaining timed-out task lease until TTL expiry", { taskId });
    }
    throw error;
  } finally {
    if (releaseLease) await releaseSummaryLease(lease);
  }
}

type TaskSummaryArgs = Parameters<typeof generateTaskSummary>[0];

async function generateAndStoreTaskSummaryWithLease(
  taskId: TaskId,
  options: { force?: boolean; agentId?: AgentId | null },
) {
  const staleMarker = await readTaskSummaryStaleMarker(taskId as TaskId);
  const owner = await prisma.task.findUnique({
    where: { id: taskId },
    select: { userId: true },
  });
  if (!owner) return null;

  const task = await prisma.task.findUnique({
    relationLoadStrategy: "join",
    where: { id: taskId },
    select: {
      id: true,
      userId: true,
      agentId: true,
      projectId: true,
      title: true,
      ticketNumber: true,
      project: {
        select: {
          teamId: true,
          team: { select: { aiProviderSettings: true } },
        },
      },
      description_: { select: { content: true } },
      Task_Summary: {
        take: 1,
        select: { content: true },
      },
      comments: {
        ...({ where: { activity: { equals: Prisma.DbNull } } }),
        orderBy: { createdAt: "desc" },
        take: MAX_COMMENT_SOURCES,
        select: {
          id: true,
          text: true,
          activity: true,
          createdAt: true,
          agentDisplayName: true,
          agent: { select: { displayName: true } },
          creator: { select: { displayName: true, email: true } },
        },
      },
    },
  });

  if (!task) return null;

  const description = convertHtmlToText(task.description_?.content ?? "");
  const defaultContext = typeof getAiDefaultModelContext === "function" ? await getAiDefaultModelContext({ trustedTeamId: task.project.teamId, userId: task.userId as UserId }) : { haiku55Enabled: false, byok: undefined };
  const systemModel = resolveSystemModel(
    "summaries",
    task.project.team?.aiProviderSettings,
    defaultContext.haiku55Enabled, defaultContext,
  );
  if (!systemModel) return null;
  if (!task.project.teamId) {
    console.error("[taskSummaries] Skipping task: task has no owning team", { taskId });
    return null;
  }

  const haikuByok = systemModel.model === "anthropic/claude-haiku-5.5" ? defaultContext.byok : undefined;
  let gatewayApiKey: string | undefined;
  try {
    gatewayApiKey = haikuByok?.credential ?? await getTeamGatewayApiKey({
      trustedTeamId: task.project.teamId,
    });
  } catch (error) {
    console.error("[taskSummaries] Skipping task: team gateway key lookup failed", { taskId, teamId: task.project.teamId, error });
    return null;
  }
  if (!gatewayApiKey) {
    console.error("[taskSummaries] Skipping task: no dedicated gateway key for team", { taskId, teamId: task.project.teamId });
    return null;
  }
  const gatewayTags: AiGatewayTags = {
    teamId: task.project.teamId as TeamId,
    projectId: task.projectId as ProjectId,
  };
  const comments = await redactSharedPrivateWaitingActivities(task.comments, task.projectId as ProjectId);
  const sources = comments
    .map((comment): Omit<SummarySource, "index"> | null => {
      const text = convertHtmlToText(
        comment.text || (comment.activity ? JSON.stringify(comment.activity) : "")
      );
      if (!text || isSessionNoise(text)) return null;
      return {
        creator:
          comment.agent?.displayName ||
          comment.agentDisplayName ||
          comment.creator?.displayName ||
          comment.creator?.email ||
          (comment.activity ? "Activity Log" : "Unknown"),
        createdAt: comment.createdAt.toISOString(),
        text,
      };
    })
    .filter(
      (source): source is Omit<SummarySource, "index"> => source !== null,
    )
    .map((source, index): SummarySource => ({
      index: index + 1,
      ...source,
    }));

  const fingerprint = createSummaryFingerprint({
    teamId: task.project.teamId as TeamId,
    title: task.title,
    ticketNumber: task.ticketNumber ?? "",
    description,
    sources,
    systemModel,
  });
  if (!options.force) {
    const storedSummary = task.Task_Summary[0]?.content?.trim();
    if (
      storedSummary &&
      extractSummaryFingerprint(storedSummary) === fingerprint
    ) {
      await clearTaskSummaryStaleMarker(taskId as TaskId, staleMarker);
      return (await scrubStoredTaskSummary(stripSummaryFingerprint(storedSummary), task.id, 0, task.projectId)) ?? stripSummaryFingerprint(storedSummary);
    }
  }

  const abortSignal = AbortSignal.timeout(SUMMARY_GENERATION_TIMEOUT_MS);
  let generated;
  try {
    generated = await generateTaskSummary({
      title: task.title,
      ticketNumber: task.ticketNumber ?? "",
      description,
      sources,
      systemModel,
      haiku55Enabled: defaultContext.haiku55Enabled,
      haikuByok,
      gatewayApiKey,
      gatewayTags,
      userId: task.userId as UserId,
      teamId: task.project.teamId as TeamId,
      projectId: task.projectId as ProjectId,
      taskId: task.id as TaskId,
      agentId: options.agentId === undefined ? task.agentId : options.agentId,
      abortSignal,
    } satisfies Omit<TaskSummaryArgs, "agentId"> & { agentId: unknown } as TaskSummaryArgs);
  } catch (error) {
    if (isAbortError(error) || abortSignal.aborted) {
      throw new SummaryGenerationTimeoutError(taskId, error);
    }
    throw error;
  }
  if (!generated) {
    console.error("[taskSummaries] Keeping the existing summary: no valid summary could be recovered", { taskId });
    return null;
  }

  const persistedSummary = appendSummaryFingerprint(
    generated.summary,
    fingerprint,
  );
  await prisma.$transaction([
    prisma.task_Summary.upsert({
      where: { taskId },
      create: {
        taskId,
        content: persistedSummary,
        updatedAt: new Date(),
      },
      update: {
        content: persistedSummary,
        updatedAt: new Date(),
      },
    }),
    prisma.description.updateMany({
      where: { taskId },
      data: { flaggedIncomplete: generated.descriptionGoodEnough },
    }),
  ]);

  await clearTaskSummaryStaleMarker(taskId as TaskId, staleMarker);
  return generated.summary;
}

async function acquireSummaryLease(
  taskId: TaskId,
): Promise<SummaryLease | "busy"> {
  const key = summaryLockKey(taskId);
  const token = randomUUID();

  try {
    const redis = await getRedis();
    const acquired = await redis.set(
      key,
      token,
      "EX",
      SUMMARY_LOCK_TTL_SECONDS,
      "NX",
    );
    if (acquired !== "OK") {
      console.log("[taskSummaries] Skipping duplicate generation: another worker holds the lease", { taskId });
      return "busy";
    }
    return { redis, key, token };
  } catch (error) {
    console.error("[taskSummaries] Deferring task: summary deduplication is unavailable", { taskId, error });
    throw new SummaryConcurrencyUnavailableError(taskId, error);
  }
}

async function scheduleSummaryRetry(taskId: TaskId, agentId?: AgentId | null) {
  const delaySeconds = 45 + Math.floor(Math.random() * 30);
  try {
    const scheduled = await scheduleJobById({
      jobId: `ai-summary-retry-for-taskId:${taskId}`,
      path: SUMMARY_RETRY_PATH,
      body: agentId === undefined ? { taskId } : { taskId, agentId },
      notBefore: Math.floor(Date.now() / 1000) + delaySeconds,
    });
    if (!scheduled) {
      throw new Error("Task summary retry scheduling lock is busy");
    }
  } catch (error) {
    throw new SummaryRetrySchedulingError(taskId, error);
  }
}

function isAbortError(error: unknown) {
  if (!error || typeof error !== "object" || !("name" in error)) return false;
  return error.name === "AbortError" || error.name === "TimeoutError";
}

async function releaseSummaryLease(lease: SummaryLease) {
  try {
    await lease.redis.eval(
      `if redis.call("get", KEYS[1]) == ARGV[1] then
         return redis.call("del", KEYS[1])
       end
       return 0`,
      1,
      lease.key,
      lease.token,
    );
  } catch (error) {
    console.error("[taskSummaries] Summary lease will expire automatically", { key: lease.key, error });
  }
}

function createSummaryFingerprint(args: {
  teamId: TeamId;
  title: string;
  ticketNumber: string;
  description: string;
  sources: SummarySource[];
  systemModel: SystemModel;
}) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        promptVersion: SUMMARY_PROMPT_VERSION,
        teamId: args.teamId,
        title: args.title,
        ticketNumber: args.ticketNumber,
        description: args.description,
        sources: args.sources,
        provider: args.systemModel.provider,
        model: args.systemModel.model,
      }),
    )
    .digest("hex");
}

function appendSummaryFingerprint(summary: string, fingerprint: string) {
  return `${stripSummaryFingerprint(summary)}\n\n[${SUMMARY_FINGERPRINT_MARKER}]: # (${fingerprint})`;
}

function extractSummaryFingerprint(summary: string) {
  const match = summary.match(
    new RegExp(
      `(?:^|\\n)\\[${SUMMARY_FINGERPRINT_MARKER}\\]: # \\(([a-f0-9]{64})\\)\\s*$`,
    ),
  );
  return match?.[1] ?? null;
}

function stripSummaryFingerprint(summary: string) {
  return summary
    .replace(
      new RegExp(
        `\\n*\\[${SUMMARY_FINGERPRINT_MARKER}\\]: # \\([a-f0-9]{64}\\)\\s*$`,
      ),
      "",
    )
    .trim();
}

async function generateTaskSummary(args: {
  title: string;
  ticketNumber: string;
  description: string;
  sources: SummarySource[];
  systemModel: SystemModel;
  haiku55Enabled: boolean;
  haikuByok?: Awaited<ReturnType<typeof getAiDefaultModelContext>>["byok"];
  gatewayApiKey?: string;
  gatewayTags?: AiGatewayTags;
  userId: UserId;
  teamId?: TeamId | null;
  projectId?: ProjectId | null;
  taskId: TaskId;
  agentId?: AgentId | null;
  abortSignal?: AbortSignal;
}) {
  if (!args.description && args.sources.length === 0) {
    return {
      summary: "Not enough content for summary",
      descriptionGoodEnough: false,
    };
  }

  const model = args.haiku55Enabled ? resolveAutomaticAiModel(
    args.haikuByok?.provider === "claude" ? "claude" : args.haikuByok?.provider === "openrouter" ? "openrouter" : "gateway",
    args.haikuByok?.provider === "claude" ? "claude-haiku-5-5" : args.systemModel.model,
    args.gatewayApiKey,
    {
      haiku55Enabled: args.haiku55Enabled,
      lookup: { trustedTeamId: args.teamId, projectId: args.projectId, userId: args.userId },
      feature: "summary",
    },
  ) : resolveLegacyAiModel("gateway", args.systemModel.model, args.gatewayApiKey);
  configureAiModelUsage(model, {
    userId: args.userId,
    teamId: args.teamId,
    projectId: args.projectId,
    taskId: args.taskId,
    agentId: args.agentId,
    provider: args.haikuByok ? aiUsageProviderForCredential(args.haikuByok.provider, args.haikuByok.credential) : args.systemModel.provider,
    feature: "summary",
    reasoningFeature: "summaries",
  });
  try {
    const result = await generateText({
      experimental_download: downloadWithoutBrotli,
      model,
      output: Output.object({ schema: taskSummaryResultSchema }),
      system: renderPrompt("task-summaries-system-2"),
      prompt: renderPrompt("task-summaries-prompt-3", (args.title), (args.ticketNumber), (args.description || "(empty)"), (formatSources(args.sources))),
      maxRetries: 2,
      maxOutputTokens: 700,
      abortSignal: args.abortSignal,
      providerOptions: providerOptionsForAiModel(
        model,
        "summary",
        args.gatewayTags
      ),
    });

    return {
      summary: result.output.summary.trim() || "Not enough content for summary",
      descriptionGoodEnough:
        Boolean(args.description) && result.output.descriptionGoodEnough,
    };
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error)) throw error;

    const recoveredSummary = recoverSummaryText(error.text);
    if (!recoveredSummary) return null;

    console.error(
      "[taskSummaries] Structured verdict was invalid; persisting the recovered summary with a conservative description verdict",
      error.cause,
    );
    return {
      summary: recoveredSummary,
      descriptionGoodEnough: false,
    };
  }
}

function recoverSummaryText(text?: string) {
  if (!text?.trim()) return null;

  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    const parsed = JSON.parse(unfenced) as { summary?: unknown };
    if (typeof parsed.summary === "string" && parsed.summary.trim()) {
      return completeRecoveredSummary(parsed.summary);
    }
  } catch (error) {
    console.warn("[taskSummaries] Could not parse the recovered summary", error instanceof Error ? error.name : "unknown");
  }

  const summaryStart = unfenced.indexOf("## What this is");
  return summaryStart >= 0
    ? completeRecoveredSummary(unfenced.slice(summaryStart))
    : null;
}

function completeRecoveredSummary(value: string) {
  const summary = value.trim();
  const whatHeader = "## What this is";
  const recentHeader = "## Recent activity";
  const whatStart = summary.indexOf(whatHeader);
  const recentStart = summary.indexOf(recentHeader);
  if (whatStart !== 0 || recentStart <= whatHeader.length) return null;

  const whatBody = summary.slice(whatHeader.length, recentStart);
  const recentBody = summary.slice(recentStart + recentHeader.length);
  if (!/(?:^|\n)- \S/.test(whatBody) || !/(?:^|\n)- \S/.test(recentBody)) {
    return null;
  }
  return summary;
}

function formatSources(sources: SummarySource[]) {
  if (sources.length === 0) return "(no comments)";
  return sources
    .map(
      (source) =>
        `[${source.index}] comment_creator: ${source.creator}\ncreated_at: ${source.createdAt}\ntext: ${source.text}`
    )
    .join("\n\n");
}
