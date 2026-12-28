import type { AgentId, ProjectId, TaskId, UserId } from '@/lib/ids';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { sanitizeAgentCredentials } from "@/lib/agents/publicAgent";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  assertAgentAssignmentChangeAllowed,
  cancelAgentMutationLeaseForHumanOverride,
} from "@/lib/mcp/tasks/agentMutationFence";
import {
  checkStateFromSuites,
  derivePullRequestDisplayState,
  parseGithubPullRequestUrl,
  type ParsedGithubPullRequestUrl,
  type PullRequestCheckState,
  type PullRequestLifecycle,
} from "./githubPullRequests";
import { pullRequestGithubAuthorization } from "./githubLinkAuth";
import { boardPullRequestAuthorization } from "./boardPullRequestAccess";

export class PullRequestLinkError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "PullRequestLinkError";
  }
}

interface GithubPullRequestMetadata {
  repositoryId: string;
  pullRequestId: string;
  title: string;
  lifecycle: PullRequestLifecycle;
  headSha: string;
  checkState: PullRequestCheckState | null;
  sourceUpdatedAt: Date;
}

export interface RefreshableTaskPullRequest {
  id: string;
  repositoryOwner: string;
  repositoryName: string;
  number: number;
  url: string;
  title: string;
  lifecycle: string;
  checkState: string;
  headSha: string | null;
  updatedAt: Date;
}

export interface PublicTaskPullRequest {
  id: string;
  repositoryOwner: string;
  repositoryName: string;
  number: number;
  url: string;
  title: string;
  lifecycle: PullRequestLifecycle;
  checkState: PullRequestCheckState;
  displayState: ReturnType<typeof derivePullRequestDisplayState>;
  headSha: string | null;
  updatedAt: Date;
}

interface LinkTaskPullRequestInput {
  taskId: TaskId | number;
  userId: UserId | number;
  agentId?: AgentId | string | null;
  teamScope?: AgentTokenTeamScope | null;
  url: string;
  boardAuthorization?: (
    projectId: ProjectId | number,
    parsed: ParsedGithubPullRequestUrl,
    userId: UserId | number,
  ) => Promise<string | null>;
  fetchMetadata?: (
    parsed: ParsedGithubPullRequestUrl,
    boardAuthorization?: () => Promise<string | null>,
  ) => Promise<GithubPullRequestMetadata>;
  db?: typeof prisma;
}

interface UnlinkTaskPullRequestsInput {
  taskId: TaskId | number;
  userId: UserId | number;
  agentId?: AgentId | string | null;
  teamScope?: AgentTokenTeamScope | null;
  db?: typeof prisma;
}

const pullRequestSelect = {
  id: true,
  repositoryOwner: true,
  repositoryName: true,
  number: true,
  url: true,
  title: true,
  lifecycle: true,
  checkState: true,
  headSha: true,
  updatedAt: true,
} satisfies Prisma.TaskPullRequestSelect;

export function toPublicTaskPullRequest(
  pullRequest: Prisma.TaskPullRequestGetPayload<{
    select: typeof pullRequestSelect;
  }>,
): PublicTaskPullRequest {
  const lifecycle = pullRequest.lifecycle as PullRequestLifecycle;
  const checkState = pullRequest.checkState as PullRequestCheckState;
  return {
    ...pullRequest,
    lifecycle,
    checkState,
    displayState: derivePullRequestDisplayState(lifecycle, checkState),
  };
}

async function githubHeaders(): Promise<Record<string, string>> {
  const authorization = await pullRequestGithubAuthorization();
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "Hypertask-Pull-Request-Linker",
    ...(authorization ? { Authorization: authorization } : {}),
  };
}

function retryWithoutAuthorization(
  status: number,
  headers: Record<string, string>,
): boolean {
  if (!headers.Authorization) return false;
  if (status === 401 || status === 403) return true;
  return status === 404 && !process.env.GITHUB_TOKEN;
}

function sendGithub(url: string, headers: Record<string, string>): Promise<Response> {
  return fetch(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(3_000),
  });
}

async function fetchGithub(url: string, boardAuthorization?: string | null): Promise<Response> {
  if (boardAuthorization) {
    return sendGithub(url, {
      Accept: "application/vnd.github+json",
      "User-Agent": "Hypertask-Pull-Request-Linker",
      Authorization: boardAuthorization,
    });
  }
  const headers = await githubHeaders();
  const send = (requestHeaders: Record<string, string>) => sendGithub(url, requestHeaders);
  const response = await send(headers);
  if (!retryWithoutAuthorization(response.status, headers)) return response;
  await response.body?.cancel().catch(githubBodyCancelFailed);
  const publicHeaders = { ...headers };
  delete publicHeaders.Authorization;
  return send(publicHeaders);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function githubId(value: unknown): string | null {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !/^\d+$/.test(String(value))
  ) {
    return null;
  }
  return String(value);
}

async function fetchGithubCheckState(
  parsed: ParsedGithubPullRequestUrl,
  headSha: string,
  boardAuthorization: string | null,
): Promise<PullRequestCheckState | null> {
  try {
    const response = await fetchGithub(
      `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repository)}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`,
      boardAuthorization,
    );
    if (!response.ok) return null;
    const value = await response.json();
    if (!isRecord(value) || !Array.isArray(value.check_runs)) return null;
    if (
      typeof value.total_count === "number" &&
      value.total_count > value.check_runs.length
    ) return null;
    return checkStateFromSuites(
      value.check_runs.filter(isRecord).map((run) => ({
        status: typeof run.status === "string" ? run.status : "",
        conclusion: typeof run.conclusion === "string" ? run.conclusion : null,
      })),
    );
  } catch {
    return null;
  }
}

function githubBodyCancelFailed(error: unknown): undefined {
  console.warn("[Pull requests] GitHub response cancel failed", error instanceof Error ? error.name : "unknown");
  return undefined;
}

function githubFetchFailed(error: unknown): null {
  console.warn("[Pull requests] GitHub request failed", error instanceof Error ? error.name : "unknown");
  return null;
}

async function readGithubPullRequest(
  url: string,
  boardAuthorization?: () => Promise<string | null>,
): Promise<{ response: Response | null; authorization: string | null }> {
  const shared = await fetchGithub(url).catch(githubFetchFailed);
  if (shared?.ok || !boardAuthorization) return { response: shared, authorization: null };
  const authorization = await boardAuthorization();
  if (!authorization) return { response: shared, authorization: null };
  await shared?.body?.cancel().catch(githubBodyCancelFailed);
  return {
    response: await fetchGithub(url, authorization).catch(githubFetchFailed),
    authorization,
  };
}

export async function fetchGithubPullRequest(
  parsed: ParsedGithubPullRequestUrl,
  boardAuthorization?: () => Promise<string | null>,
): Promise<GithubPullRequestMetadata> {
  const { response, authorization } = await readGithubPullRequest(
    `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repository)}/pulls/${parsed.number}`,
    boardAuthorization,
  );
  if (!response) {
    throw new PullRequestLinkError(
      "GitHub could not verify this pull request",
      502,
      "github_unavailable",
    );
  }

  if (response.status === 404) {
    throw new PullRequestLinkError("Pull request not found", 404, "pr_not_found");
  }
  if (!response.ok) {
    throw new PullRequestLinkError(
      "GitHub could not verify this pull request",
      502,
      "github_unavailable",
    );
  }

  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new PullRequestLinkError(
      "GitHub returned invalid pull request metadata",
      502,
      "invalid_github_response",
    );
  }
  const base = isRecord(value) && isRecord(value.base) ? value.base : null;
  const repository = base && isRecord(base.repo) ? base.repo : null;
  const head = isRecord(value) && isRecord(value.head) ? value.head : null;
  const repositoryId = githubId(repository?.id);
  const pullRequestId = isRecord(value) ? githubId(value.id) : null;
  const updatedAt = new Date(
    isRecord(value) && typeof value.updated_at === "string"
      ? value.updated_at
      : Number.NaN,
  );
  if (
    !isRecord(value) ||
    typeof value.html_url !== "string" ||
    value.html_url.toLowerCase() !== parsed.url ||
    !repositoryId ||
    !pullRequestId ||
    typeof value.title !== "string" ||
    !head ||
    typeof head.sha !== "string" ||
    Number.isNaN(updatedAt.getTime())
  ) {
    throw new PullRequestLinkError(
      "GitHub returned invalid pull request metadata",
      502,
      "invalid_github_response",
    );
  }

  let lifecycle: PullRequestLifecycle = "open";
  if (value.merged_at) lifecycle = "merged";
  else if (value.state === "closed") lifecycle = "closed";

  return {
    repositoryId,
    pullRequestId,
    title: value.title,
    lifecycle,
    headSha: head.sha,
    checkState: await fetchGithubCheckState(parsed, head.sha, authorization),
    sourceUpdatedAt: updatedAt,
  };
}

export async function refreshTaskPullRequests(
  taskId: TaskId | number,
  pullRequests: RefreshableTaskPullRequest[],
  {
    db = prisma,
    fetchMetadata = fetchGithubPullRequest,
    now = new Date(),
    projectId,
    userId,
    boardAuthorization,
  }: Pick<LinkTaskPullRequestInput, "db" | "fetchMetadata" | "boardAuthorization"> & { now?: Date; projectId?: ProjectId | number; userId?: UserId | number } = {},
): Promise<RefreshableTaskPullRequest[]> {
  const resolveBoardAuth = boardAuthorization ?? (projectId !== undefined && userId !== undefined
    ? (boardId: ProjectId | number, parsed: ParsedGithubPullRequestUrl, reader: number) => boardPullRequestAuthorization(boardId, parsed, reader, { db })
    : undefined);
  return Promise.all(pullRequests.map(async (pullRequest) => {
    if (
      pullRequest.lifecycle === "merged" ||
      now.getTime() - pullRequest.updatedAt.getTime() < 60_000
    ) return pullRequest;

    const parsed = parseGithubPullRequestUrl(pullRequest.url);
    if (
      !parsed ||
      parsed.owner !== pullRequest.repositoryOwner ||
      parsed.repository !== pullRequest.repositoryName ||
      parsed.number !== pullRequest.number
    ) return pullRequest;

    try {
      const metadata = await fetchMetadata(
        parsed,
        resolveBoardAuth && projectId !== undefined && userId !== undefined ? () => resolveBoardAuth(projectId, parsed, userId) : undefined,
      );
      const checkState = metadata.checkState
        ?? (pullRequest.headSha === metadata.headSha
          ? pullRequest.checkState
          : "pending");
      const data = {
        githubRepositoryId: metadata.repositoryId,
        githubPullRequestId: metadata.pullRequestId,
        title: metadata.title,
        lifecycle: metadata.lifecycle,
        headSha: metadata.headSha,
        checkState,
        sourceUpdatedAt: metadata.sourceUpdatedAt,
        updatedAt: now,
      };
      const updated = await db.taskPullRequest.updateMany({
        where: {
          id: pullRequest.id,
          taskId,
          updatedAt: pullRequest.updatedAt,
          OR: [
            { sourceUpdatedAt: null },
            { sourceUpdatedAt: { lte: metadata.sourceUpdatedAt } },
          ],
        },
        data,
      });
      if (updated.count > 0) {
        return {
          ...pullRequest,
          title: data.title,
          lifecycle: data.lifecycle,
          headSha: data.headSha,
          checkState: data.checkState,
          updatedAt: data.updatedAt,
        };
      }
      return await db.taskPullRequest.findUnique({
        where: { id: pullRequest.id },
        select: pullRequestSelect,
      }) ?? pullRequest;
    } catch (error) {
      console.warn("[Pull requests] GitHub refresh failed", pullRequest.url, error);
      return pullRequest;
    }
  }));
}

export async function linkTaskPullRequest({
  taskId,
  userId,
  agentId = null,
  teamScope,
  url,
  fetchMetadata = fetchGithubPullRequest,
  db = prisma,
  boardAuthorization = (projectId, pullRequest, reader) =>
    boardPullRequestAuthorization(projectId, pullRequest, reader, { db }),
}: LinkTaskPullRequestInput): Promise<{
  created: boolean;
  pullRequest: PublicTaskPullRequest;
}> {
  const parsed = parseGithubPullRequestUrl(url);
  if (!parsed) {
    throw new PullRequestLinkError(
      "Use a full GitHub pull request URL",
      400,
      "invalid_pr_url",
    );
  }

  const authorizedTask = await db.task.findFirst({
    where: {
      id: taskId,
      status: { not: "Deleted" },
      project: taskWriteAccessWhere(userId, agentId, teamScope),
    },
    select: { id: true, projectId: true },
  });
  if (!authorizedTask) {
    throw new PullRequestLinkError(
      "Task not found or access denied",
      404,
      "task_not_found",
    );
  }

  const existing = await db.taskPullRequest.findUnique({
    where: {
      taskId_repositoryOwner_repositoryName_number: {
        taskId,
        repositoryOwner: parsed.owner,
        repositoryName: parsed.repository,
        number: parsed.number,
      },
    },
    select: pullRequestSelect,
  });
  if (existing) {
    return { created: false, pullRequest: toPublicTaskPullRequest(existing) };
  }

  const metadata = await fetchMetadata(parsed, () =>
    boardAuthorization(authorizedTask.projectId, parsed, userId));

  try {
    return await db.$transaction(async (transaction) => {
      if (teamScope != null) await transaction.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
      const task = await transaction.task.findFirst({
        where: {
          id: taskId,
          status: { not: "Deleted" },
          project: taskWriteAccessWhere(userId, agentId, teamScope),
        },
        select: { id: true, updatedByUserIds: true },
      });
      if (!task) {
        throw new PullRequestLinkError(
          "Task not found or access denied",
          404,
          "task_not_found",
        );
      }

      const identity = {
        taskId_repositoryOwner_repositoryName_number: {
          taskId,
          repositoryOwner: parsed.owner,
          repositoryName: parsed.repository,
          number: parsed.number,
        },
      };
      const existing = await transaction.taskPullRequest.findUnique({
        where: identity,
        select: pullRequestSelect,
      });
      if (existing) {
        return { created: false, pullRequest: toPublicTaskPullRequest(existing) };
      }

      const [user, agent] = await Promise.all([
        transaction.user.findUnique({
          where: { id: userId },
          select: { id: true, displayName: true, photoURL: true, email: true },
        }),
        agentId
          ? transaction.agent.findFirst({
              where: { id: agentId, userId, revokedAt: null },
              select: { id: true, userId: true, displayName: true, photoURL: true },
            })
          : null,
      ]);
      if (!user || (agentId && !agent)) {
        throw new PullRequestLinkError("Unauthorized", 401, "unauthorized");
      }

      await assertAgentAssignmentChangeAllowed(
        transaction,
        taskId as TaskId,
        agentId as AgentId | null | undefined,
        userId as UserId,
        { allowHumanOverride: !agentId },
      );
      if (!agentId) {
        await cancelAgentMutationLeaseForHumanOverride(
          transaction,
          taskId as TaskId,
          userId as UserId,
        );
      }

      const created = await transaction.taskPullRequest.create({
        data: {
          taskId,
          repositoryOwner: parsed.owner,
          repositoryName: parsed.repository,
          githubRepositoryId: metadata.repositoryId,
          githubPullRequestId: metadata.pullRequestId,
          number: parsed.number,
          url: parsed.url,
          title: metadata.title,
          lifecycle: metadata.lifecycle,
          checkState: metadata.checkState ?? "pending",
          headSha: metadata.headSha,
          sourceUpdatedAt: metadata.sourceUpdatedAt,
        },
        select: pullRequestSelect,
      });

      const activity = sanitizeAgentCredentials({
        type: "TaskPullRequest",
        data: {
          fromUserId: userId,
          fromUser: user,
          fromAgent: agent,
          action: "linked",
          pullRequest: {
            url: created.url,
            title: created.title,
            number: created.number,
            repository: `${created.repositoryOwner}/${created.repositoryName}`,
            displayState: derivePullRequestDisplayState(
              metadata.lifecycle,
              metadata.checkState ?? "pending",
            ),
          },
        },
      });
      await transaction.comment.create({
        data: {
          text: "",
          taskId,
          agentId: agent?.id ?? null,
          activity: activity as Prisma.InputJsonValue,
        },
      });

      await transaction.task.update({
        where: { id: taskId },
        data: {
          updatedAt: new Date(),
          ...(!task.updatedByUserIds.includes(userId)
            ? { updatedByUserIds: { push: userId } }
            : {}),
        },
      });

      return { created: true, pullRequest: toPublicTaskPullRequest(created) };
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const existing = await db.taskPullRequest.findUnique({
        where: {
          taskId_repositoryOwner_repositoryName_number: {
            taskId,
            repositoryOwner: parsed.owner,
            repositoryName: parsed.repository,
            number: parsed.number,
          },
        },
        select: pullRequestSelect,
      });
      if (existing) {
        return { created: false, pullRequest: toPublicTaskPullRequest(existing) };
      }

      const linkedElsewhere = await db.taskPullRequest.findUnique({
        where: {
          repositoryOwner_repositoryName_number: {
            repositoryOwner: parsed.owner,
            repositoryName: parsed.repository,
            number: parsed.number,
          },
        },
        select: { id: true },
      });
      if (linkedElsewhere) {
        throw new PullRequestLinkError(
          "Pull request is already linked to a task",
          409,
          "pr_already_linked",
        );
      }
    }
    throw error;
  }
}

export async function unlinkTaskPullRequests({
  taskId,
  userId,
  agentId = null,
  teamScope,
  db = prisma,
}: UnlinkTaskPullRequestsInput): Promise<{ removed: number }> {
  return db.$transaction(async (transaction) => {
    if (teamScope != null) await transaction.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
    const task = await transaction.task.findFirst({
      where: {
        id: taskId,
        status: { not: "Deleted" },
        project: taskWriteAccessWhere(userId, agentId, teamScope),
      },
      select: { id: true, updatedByUserIds: true },
    });
    if (!task) {
      throw new PullRequestLinkError(
        "Task not found or access denied",
        404,
        "task_not_found",
      );
    }

    const [user, agent] = await Promise.all([
      transaction.user.findUnique({
        where: { id: userId },
        select: { id: true, displayName: true, photoURL: true, email: true },
      }),
      agentId
        ? transaction.agent.findFirst({
            where: { id: agentId, userId, revokedAt: null },
            select: { id: true, userId: true, displayName: true, photoURL: true },
          })
        : null,
    ]);
    if (!user || (agentId && !agent)) {
      throw new PullRequestLinkError("Unauthorized", 401, "unauthorized");
    }

    await assertAgentAssignmentChangeAllowed(
      transaction,
      taskId as TaskId,
      agentId as AgentId | null | undefined,
      userId as UserId,
      { allowHumanOverride: !agentId },
    );

    const links = await transaction.taskPullRequest.findMany({
      where: { taskId },
      select: {
        repositoryOwner: true,
        repositoryName: true,
        number: true,
        url: true,
        title: true,
        lifecycle: true,
        checkState: true,
      },
    });
    if (links.length === 0) return { removed: 0 };

    if (!agentId) {
      await cancelAgentMutationLeaseForHumanOverride(transaction, taskId as TaskId, userId as UserId);
    }

    await transaction.taskPullRequest.deleteMany({ where: { taskId } });
    for (const link of links) {
      const activity = sanitizeAgentCredentials({
        type: "TaskPullRequest",
        data: {
          fromUserId: userId,
          fromUser: user,
          fromAgent: agent,
          action: "unlinked",
          pullRequest: {
            url: link.url,
            title: link.title,
            number: link.number,
            repository: `${link.repositoryOwner}/${link.repositoryName}`,
            displayState: derivePullRequestDisplayState(
              link.lifecycle as PullRequestLifecycle,
              link.checkState as PullRequestCheckState,
            ),
          },
        },
      });
      await transaction.comment.create({
        data: {
          text: "",
          taskId,
          agentId: agent?.id ?? null,
          activity: activity as Prisma.InputJsonValue,
        },
      });
    }
    await transaction.task.update({
      where: { id: taskId },
      data: {
        updatedAt: new Date(),
        ...(!task.updatedByUserIds.includes(userId)
          ? { updatedByUserIds: { push: userId } }
          : {}),
      },
    });
    return { removed: links.length };
  });
}

export { pullRequestSelect };
