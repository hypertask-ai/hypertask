import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { lockAgentMutationFence } from "@/lib/mcp/tasks/agentMutationFence";
import { sanitizeAgentCredentials } from "@/lib/agents/publicAgent";
import {
  checkStateFromSuites,
  derivePullRequestDisplayState,
  isStaleCheckSuiteObservation,
  isStalePullRequestObservation,
  type PullRequestCheckState,
  type PullRequestDisplayState,
  type PullRequestLifecycle,
} from "./githubPullRequests";

interface PullRequestWebhookUpdate {
  boardId: ProjectId | number;
  ticketNumber?: string | null;
  repositoryOwner: string;
  repositoryName: string;
  repositoryId: string;
  pullRequestId: string;
  number: number;
  url: string;
  title: string;
  lifecycle: PullRequestLifecycle;
  headSha: string;
  sourceUpdatedAt: Date;
  action: "opened" | "reopened" | "synchronize" | "closed";
  actorUserId: UserId | number;
}

interface CheckSuiteWebhookUpdate {
  repositoryOwner: string;
  repositoryName: string;
  repositoryId?: string;
  number: number;
  githubAppId: string;
  appName: string;
  headSha: string;
  status: string;
  conclusion: string | null;
  sourceUpdatedAt: Date;
}

type Transaction = Prisma.TransactionClient;

function activityData(activity: unknown): Record<string, unknown> | null {
  if (!activity || typeof activity !== "object" || Array.isArray(activity)) return null;
  const data = (activity as { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

async function explicitUnlink(
  transaction: Transaction,
  taskId: TaskId | number,
  input: Pick<PullRequestWebhookUpdate, "repositoryOwner" | "repositoryName" | "number">,
): Promise<boolean> {
  const latest = await transaction.comment.findFirst({
    where: {
      taskId,
      AND: [
        { activity: { path: ["type"], equals: "TaskPullRequest" } },
        {
          activity: {
            path: ["data", "pullRequest", "repository"],
            equals: `${input.repositoryOwner}/${input.repositoryName}`,
          },
        },
        {
          activity: {
            path: ["data", "pullRequest", "number"],
            equals: input.number,
          },
        },
      ],
    },
    orderBy: { id: "desc" },
    select: { activity: true },
  });
  return activityData(latest?.activity)?.action === "unlinked";
}

async function writePullRequestActivity(
  transaction: Transaction,
  input: {
    taskId: TaskId | number;
    actor?: {
      id: number;
      displayName: string | null;
      photoURL: string | null;
      email: string | null;
    } | null;
    action: "linked" | "state_changed" | "closed";
    pullRequest: {
      url: string;
      title: string;
      number: number;
      repository: string;
      displayState: PullRequestDisplayState;
    };
  },
) {
  const activity = sanitizeAgentCredentials({
    type: "TaskPullRequest",
    data: {
      ...(input.actor
        ? { fromUserId: input.actor.id, fromUser: input.actor }
        : {}),
      action: input.action,
      pullRequest: input.pullRequest,
    },
  });
  await transaction.comment.create({
    data: {
      text: "",
      taskId: input.taskId,
      activity: activity as Prisma.InputJsonValue,
    },
  });
}

export async function syncPullRequestFromWebhook(
  input: PullRequestWebhookUpdate,
): Promise<{
  linked: number;
  updated: number;
  taskIds: (TaskId | number)[];
  suppressed: boolean;
  stale?: boolean;
}> {
  return prisma.$transaction(async (transaction) => {
    const existingLinks = await transaction.taskPullRequest.findMany({
      where: {
        OR: [
          { repositoryOwner: input.repositoryOwner, repositoryName: input.repositoryName, number: input.number },
          ...(input.repositoryId ? [{ githubRepositoryId: input.repositoryId, number: input.number }] : []),
        ],
        task: {
          projectId: input.boardId,
          status: { not: "Deleted" },
        },
      },
      select: { id: true, taskId: true },
    });

    const existingIdByTaskId = new Map(existingLinks.filter((l) => l.id).map((l) => [l.taskId, l.id] as const));
    let taskIds = [...new Set(existingLinks.map((link) => link.taskId))];
    const affectedTaskIds: (TaskId | number)[] = [];
    if (taskIds.length === 0) {
      const globallyLinked = await transaction.taskPullRequest.findUnique({
        where: {
          repositoryOwner_repositoryName_number: {
            repositoryOwner: input.repositoryOwner,
            repositoryName: input.repositoryName,
            number: input.number,
          },
        },
        select: { id: true },
      });
      if (globallyLinked || (input.repositoryId && (await transaction.taskPullRequest.findMany({
        where: { githubRepositoryId: input.repositoryId, number: input.number },
        select: { id: true },
        take: 1,
      })).length > 0)) {
        return { linked: 0, updated: 0, taskIds: [], suppressed: false };
      }
    }
    if (taskIds.length === 0 && input.ticketNumber) {
      const task = await transaction.task.findFirst({
        where: {
          projectId: input.boardId,
          ticketNumber: input.ticketNumber,
          status: { not: "Deleted" },
        },
        select: { id: true },
      });
      if (task) {
        if (await explicitUnlink(transaction, task.id, input)) {
          return { linked: 0, updated: 0, taskIds: [], suppressed: true };
        }
        taskIds = [task.id];
      }
    }
    if (taskIds.length === 0) {
      return { linked: 0, updated: 0, taskIds: [], suppressed: false };
    }

    const actor = await transaction.user.findUnique({
      where: { id: input.actorUserId },
      select: { id: true, displayName: true, photoURL: true, email: true },
    });
    let linked = 0;
    let updated = 0;
    let suppressed = false;
    let stale = false;

    for (const taskId of taskIds) {
      await lockAgentMutationFence(transaction, taskId as TaskId);
      if (await explicitUnlink(transaction, taskId, input)) {
        suppressed = true;
        continue;
      }
      const existingId = existingIdByTaskId.get(taskId);
      const identity = {
        taskId_repositoryOwner_repositoryName_number: {
          taskId,
          repositoryOwner: input.repositoryOwner,
          repositoryName: input.repositoryName,
          number: input.number,
        },
      };
      const inserted = existingId ? { count: 0 } : await transaction.taskPullRequest.createMany({
        data: {
          id: randomUUID(),
          taskId,
          repositoryOwner: input.repositoryOwner,
          repositoryName: input.repositoryName,
          githubRepositoryId: input.repositoryId,
          githubPullRequestId: input.pullRequestId,
          number: input.number,
          url: input.url,
          title: input.title,
          lifecycle: input.lifecycle,
          checkState: "pending",
          headSha: input.headSha,
          sourceUpdatedAt: input.sourceUpdatedAt,
          updatedAt: new Date(),
        },
        skipDuplicates: true,
      });

      if (existingId) await transaction.$queryRaw`SELECT "id" FROM "TaskPullRequest" WHERE "id" = ${existingId} FOR UPDATE`;
      else await transaction.$queryRaw`SELECT "id" FROM "TaskPullRequest" WHERE "taskId" = ${taskId} AND "repositoryOwner" = ${input.repositoryOwner} AND "repositoryName" = ${input.repositoryName} AND "number" = ${input.number} FOR UPDATE`;
      const current = await transaction.taskPullRequest.findUnique({ where: existingId ? { id: existingId } : identity });
      if (!current) continue;

      const wasCreated = inserted.count === 1;
      if (!wasCreated && isStalePullRequestObservation(current, input)) {
        stale = true;
        continue;
      }

      const previousDisplayState = derivePullRequestDisplayState(
        current.lifecycle as PullRequestLifecycle,
        current.checkState as PullRequestCheckState,
      );
      const lifecycle =
        current.lifecycle === "merged" &&
        input.lifecycle !== "merged" &&
        input.action !== "reopened"
          ? "merged"
          : input.lifecycle;
      const checkState =
        current.headSha !== input.headSha
          ? checkStateFromSuites(
              await transaction.taskPullRequestCheckSuite.findMany({
                where: { pullRequestId: current.id, headSha: input.headSha },
                select: { status: true, conclusion: true },
              }),
            )
          : current.checkState;
      const pullRequest = wasCreated
        ? current
        : await transaction.taskPullRequest.update({
            where: { id: current.id },
            data: {
              repositoryOwner: input.repositoryOwner,
              repositoryName: input.repositoryName,
              githubRepositoryId: input.repositoryId,
              githubPullRequestId: input.pullRequestId,
              url: input.url,
              title: input.title,
              lifecycle,
              checkState,
              headSha: input.headSha,
              sourceUpdatedAt: input.sourceUpdatedAt,
            },
          });
      const displayState = derivePullRequestDisplayState(
        pullRequest.lifecycle as PullRequestLifecycle,
        pullRequest.checkState as PullRequestCheckState,
      );

      affectedTaskIds.push(taskId);
      if (wasCreated || displayState !== previousDisplayState) {
        let activityAction: "linked" | "state_changed" | "closed" = "closed";
        if (wasCreated) activityAction = "linked";
        else if (pullRequest.lifecycle === "open") {
          activityAction = "state_changed";
        }
        await writePullRequestActivity(transaction, {
          taskId,
          actor: wasCreated ? actor : null,
          action: activityAction,
          pullRequest: {
            url: pullRequest.url,
            title: pullRequest.title,
            number: pullRequest.number,
            repository: `${pullRequest.repositoryOwner}/${pullRequest.repositoryName}`,
            displayState,
          },
        });
      }
      if (wasCreated) linked += 1;
      else updated += 1;
    }

    return {
      linked,
      updated,
      taskIds: [...new Set(affectedTaskIds)],
      suppressed: suppressed && affectedTaskIds.length === 0,
      ...(stale && affectedTaskIds.length === 0 ? { stale: true } : {}),
    };
  });
}

export async function syncCheckSuiteFromWebhook(
  input: CheckSuiteWebhookUpdate,
): Promise<{ updated: number; taskIds: (TaskId | number)[] }> {
  return prisma.$transaction(async (transaction) => {
    const pullRequests = await transaction.taskPullRequest.findMany({
      where: {
        OR: [
          { repositoryOwner: input.repositoryOwner, repositoryName: input.repositoryName, number: input.number },
          ...(input.repositoryId ? [{ githubRepositoryId: input.repositoryId, number: input.number }] : []),
        ],
        lifecycle: "open",
        task: { status: { not: "Deleted" } },
      },
    });
    const taskIds: (TaskId | number)[] = [];

    for (const pullRequest of pullRequests) {
      await transaction.$queryRaw`
        SELECT "id" FROM "TaskPullRequest"
        WHERE "id" = ${pullRequest.id}
        FOR UPDATE
      `;
      const currentPullRequest = await transaction.taskPullRequest.findUnique({
        where: { id: pullRequest.id },
      });
      if (
        !currentPullRequest ||
        currentPullRequest.lifecycle !== "open"
      ) {
        continue;
      }
      const matchesCurrentHead = currentPullRequest.headSha === input.headSha;
      if (!matchesCurrentHead && currentPullRequest.sourceUpdatedAt && input.sourceUpdatedAt < currentPullRequest.sourceUpdatedAt) continue;
      const existingSuite =
        await transaction.taskPullRequestCheckSuite.findUnique({
          where: {
            pullRequestId_githubAppId: {
              pullRequestId: pullRequest.id,
              githubAppId: input.githubAppId,
            },
          },
        });
      if (!matchesCurrentHead && existingSuite && existingSuite.headSha !== input.headSha && existingSuite.sourceUpdatedAt > input.sourceUpdatedAt) continue;
      if (isStaleCheckSuiteObservation(existingSuite, input)) {
        continue;
      }

      await transaction.taskPullRequestCheckSuite.upsert({
        where: {
          pullRequestId_githubAppId: {
            pullRequestId: pullRequest.id,
            githubAppId: input.githubAppId,
          },
        },
        create: {
          pullRequestId: pullRequest.id,
          githubAppId: input.githubAppId,
          appName: input.appName,
          headSha: input.headSha,
          status: input.status,
          conclusion: input.conclusion,
          sourceUpdatedAt: input.sourceUpdatedAt,
        },
        update: {
          appName: input.appName,
          headSha: input.headSha,
          status: input.status,
          conclusion: input.conclusion,
          sourceUpdatedAt: input.sourceUpdatedAt,
        },
      });
      const suites = await transaction.taskPullRequestCheckSuite.findMany({
        where: { pullRequestId: pullRequest.id, headSha: input.headSha },
        select: { status: true, conclusion: true },
      });
      const checkState = checkStateFromSuites(suites);
      if (currentPullRequest.headSha !== input.headSha) continue;
      if (checkState === currentPullRequest.checkState) continue;

      const updated = await transaction.taskPullRequest.update({
        where: { id: currentPullRequest.id },
        data: { checkState },
      });
      await writePullRequestActivity(transaction, {
        taskId: currentPullRequest.taskId,
        action: "state_changed",
        pullRequest: {
          url: updated.url,
          title: updated.title,
          number: updated.number,
          repository: `${updated.repositoryOwner}/${updated.repositoryName}`,
          displayState: derivePullRequestDisplayState(
            updated.lifecycle as PullRequestLifecycle,
            checkState,
          ),
        },
      });
      taskIds.push(currentPullRequest.taskId);
    }

    return { updated: taskIds.length, taskIds: [...new Set(taskIds)] };
  });
}
