import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { createCommentService } from "@/utils/controllers/comments/createCommentService";
import { generalConfig } from "@/lib/configs/general.config";
import { hasValidCronAuthorization } from "@/lib/cronAuthorization";
import { decryptSecret } from "@/lib/crypto/byokCipher";
import { batchBackgroundAiEnabled } from "@/app/api/ai/_lib/planGate";
import type { ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { getRedis } from "@/lib/redis";
import {
  needsSlackThreadSummary,
  slackIdleCutoffTs,
} from "@/lib/slack/idle";
import {
  prepareSlackSummaryForBatch,
  submitSlackSummaryBatches,
  type SlackBatchEntry,
} from "@/lib/slack/threadSummaryBatch";
import {
  buildSlackThreadSummaryComment,
  type SlackThreadSource,
} from "@/lib/slack/threadSummary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SUMMARY_LEASE_MS = 330_000;
const SUMMARY_DELIVERED_TTL_MS = 24 * 60 * 60 * 1000;

type SummaryRedis = Pick<
  Awaited<ReturnType<typeof getRedis>>,
  "set" | "get" | "eval"
>;

type SummaryTask = { id: number; projectId: number; userId: number };

type TeamThread = { matchedTaskIds: number[]; install: { teamId: string } };

export async function GET(request: NextRequest) {
  if (
    !hasValidCronAuthorization(
      request.headers.get("authorization"),
      process.env.CRON_SECRET,
    )
  ) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const nowMs = Date.now();
  const candidatesPromise = prisma.slackWatchedThread.findMany({
    relationLoadStrategy: "join",
    where: {
      lastMessageTs: { lte: slackIdleCutoffTs(nowMs) },
      summaryBatchId: null,
      OR: [
        { lastSummarizedTs: null },
        {
          lastSummarizedTs: {
            lt: prisma.slackWatchedThread.fields.lastMessageTs,
          },
        },
      ],
    },
    orderBy: { lastMessageTs: "asc" },
    take: 50,
    include: {
      install: {
        include: {
          team: { select: { aiProviderSettings: true } },
        },
      },
    },
  });
  const botUserPromise = prisma.user.findUnique({
    where: { id: generalConfig.hyperAiId },
    select: { id: true, email: true, displayName: true, photoURL: true },
  });
  const [candidates, botUser, redis] = await Promise.all([
    candidatesPromise,
    botUserPromise,
    loadSummaryRedis(),
  ]);
  const threads = candidates.filter((thread) =>
    needsSlackThreadSummary(thread, nowMs),
  );
  if (!botUser) {
    return NextResponse.json(
      { error: "HyperAI user not found" },
      { status: 500 },
    );
  }

  const failures: string[] = [];
  const userNameCache = new Map<string, Promise<string>>();
  let summarized = 0;
  const batchEntries: SlackBatchEntry[] = [];
  const tasksByTeam = new Map<string, Map<number, SummaryTask>>();
  const batchEnabledByInstaller = new Map<number, Promise<boolean>>();
  const heldLeases: Array<{ threadId: string; token: string }> = [];

  for (const thread of threads) {
    const leaseToken = randomUUID();
    if (redis) {
      const claimed = await redis.set(
        `slack:thread-summary:lease:${thread.id}`,
        leaseToken,
        "PX",
        SUMMARY_LEASE_MS,
        "NX",
      );
      if (claimed !== "OK") continue;
    }
    let leaseTransferred = false;
    try {
      const { teamId, installedByUserId } = thread.install;
      let teamTasks = tasksByTeam.get(teamId);
      if (!teamTasks) {
        teamTasks = await loadTeamTasks(teamId, threads);
        tasksByTeam.set(teamId, teamTasks);
      }
      const tasks = tasksForThread(thread.matchedTaskIds, teamTasks);
      if (tasks.length === 0) {
        await markThreadSummarized(thread.id, thread.lastMessageTs);
        continue;
      }

      const projectIds = [...new Set(tasks.map((task) => task.projectId))];
      const summaryContext = {
        aiProviderSettings: thread.install.team.aiProviderSettings,
        botToken: decryptSecret(thread.install.encryptedBotToken),
        channelId: thread.channelId,
        installedByUserId: thread.install.installedByUserId as UserId,
        projectId: projectIds.length === 1 ? projectIds[0] as ProjectId : null,
        taskId: tasks.length === 1 ? tasks[0].id as TaskId : null,
        teamId: thread.install.teamId as TeamId,
        threadTs: thread.threadTs,
        userNameCache,
      };
      let source: SlackThreadSource | undefined;
      const batchEnabled = batchEnabledByInstaller.get(installedByUserId)
        ?? batchBackgroundAiEnabled(thread.install.installedByUserId);
      batchEnabledByInstaller.set(installedByUserId, batchEnabled);
      if (await batchEnabled) {
        const prepared = await prepareSlackSummaryForBatch(summaryContext, thread, tasks.map((task) => task.id as TaskId));
        if (prepared.type === "empty") {
          await markThreadSummarized(thread.id, thread.lastMessageTs);
          continue;
        }
        if (prepared.type === "batch") {
          batchEntries.push(prepared.entry);
          leaseTransferred = true;
          if (redis) heldLeases.push({ threadId: thread.id, token: leaseToken });
          continue;
        }
        source = prepared.source;
      }
      const commentText = await buildSlackThreadSummaryComment({ ...summaryContext, source });
      if (!commentText) {
        await markThreadSummarized(thread.id, thread.lastMessageTs);
        continue;
      }

      for (const task of tasks) {
        const deliveredKey = `slack:thread-summary:delivered:${thread.id}:${thread.lastMessageTs}:${task.id}`;
        if (redis && await redis.get(deliveredKey)) continue;
        await createCommentService({
          text: commentText,
          creatorId: botUser.id,
          taskId: task.id,
          ownerId: task.userId,
          currentUser: botUser,
          agentId: null,
          processTaskReferences: false,
          trustedCaller: true,
        });
        if (redis) await redis.set(deliveredKey, "1", "PX", SUMMARY_DELIVERED_TTL_MS);
      }
      await markThreadSummarized(thread.id, thread.lastMessageTs);
      summarized += 1;
    } catch (error) {
      failures.push(thread.id);
      console.error("Slack thread summary failed", { threadId: thread.id, error });
    } finally {
      if (redis && !leaseTransferred) {
        await releaseSummaryLease(redis, thread.id, leaseToken);
      }
    }
  }

  const batched = await submitSlackSummaryBatches(batchEntries).finally(() => {
    if (!redis) return;
    return Promise.all(
      heldLeases.map(({ threadId, token }) => releaseSummaryLease(redis, threadId, token)),
    );
  });
  failures.push(...batched.failed);

  return NextResponse.json({
    candidates: threads.length,
    summarized,
    batched: batched.queued.length,
    failed: failures,
  });
}

async function loadTeamTasks(
  teamId: string,
  threads: TeamThread[],
): Promise<Map<number, SummaryTask>> {
  const teamTaskIds = [
    ...new Set(
      threads
        .filter((thread) => thread.install.teamId === teamId)
        .flatMap((thread) => thread.matchedTaskIds),
    ),
  ];
  if (teamTaskIds.length === 0) return new Map();
  const tasks = await prisma.task.findMany({
    where: {
      id: { in: teamTaskIds },
      status: { not: "Deleted" },
      project: { teamId },
    },
    select: { id: true, projectId: true, userId: true },
  });
  return new Map(tasks.map((task) => [task.id, task]));
}

function tasksForThread(
  matchedTaskIds: number[],
  teamTasks: Map<number, SummaryTask>,
): SummaryTask[] {
  return [...new Set(matchedTaskIds)].flatMap((id) => {
    const task = teamTasks.get(id);
    return task ? [task] : [];
  });
}

async function loadSummaryRedis(): Promise<SummaryRedis | null> {
  try {
    return await getRedis();
  } catch (error) {
    if (process.env.REDIS_URL) {
      console.error("Slack summary lease unavailable", error);
    }
    return null;
  }
}

async function releaseSummaryLease(
  redis: SummaryRedis,
  threadId: string,
  token: string,
) {
  await redis.eval(
    'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0',
    1,
    `slack:thread-summary:lease:${threadId}`,
    token,
  ).catch((error: unknown) => {
    console.warn("[slack-thread-summaries] summary lease release failed", { error: error instanceof Error ? error.message : "unknown" });
  });
}

async function markThreadSummarized(id: string, lastMessageTs: string) {
  await prisma.slackWatchedThread.update({
    where: { id },
    data: { lastSummarizedTs: lastMessageTs },
    select: { id: true },
  });
}
