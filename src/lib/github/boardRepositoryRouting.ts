import prisma from "@/lib/prisma";

import {
  githubRepositoryId,
  resolveBoardGithubRepository,
  type BoardGithubRepositoryMapping,
} from "./boardConnections";

export async function lookupBoardForGithubRepository(repository: {
  fullName?: unknown;
  id?: unknown;
  isPrivate?: unknown;
  isFork?: unknown;
}): Promise<{ boardId: number; mapping: BoardGithubRepositoryMapping } | null> {
  if (typeof repository.fullName !== "string") return null;

  const fullName = repository.fullName.toLowerCase();
  const repositoryId = githubRepositoryId(repository.id);
  const rows = await prisma.boardGithubRepository.findMany({
    where: repositoryId
      ? {
          revokedAt: null,
          OR: [
            { repositoryId },
            { repositoryId: null, fullName },
          ],
        }
      : { fullName, revokedAt: null },
    select: {
      projectId: true,
      fullName: true,
      repositoryId: true,
      provenance: true,
      installationId: true,
      revokedAt: true,
    },
  }) as BoardGithubRepositoryMapping[];

  const boardId = resolveBoardGithubRepository(repository, rows);
  if (boardId === null) return null;

  const mapping = rows.find(
    (row) =>
      row.revokedAt === null &&
      row.projectId === boardId &&
      resolveBoardGithubRepository(repository, [row]) === boardId,
  );
  if (!mapping) return null;

  if (mapping.provenance === "installed" && mapping.repositoryId !== null && mapping.fullName !== fullName && typeof prisma.boardGithubRepository.updateMany === "function") {
    try {
      await prisma.boardGithubRepository.updateMany({ where: { projectId: boardId, repositoryId: mapping.repositoryId, provenance: "installed", revokedAt: null }, data: { fullName } });
      return { boardId, mapping: { ...mapping, fullName } };
    } catch (error) { console.warn("[GitHub webhook] Could not update renamed repository mapping.", { boardId, repositoryId: mapping.repositoryId, error }); }
  }

  return { boardId, mapping };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

async function syncRenamedRepositoryMapping(repositoryId: string, fullName: string): Promise<number> {
  try {
    return (await prisma.boardGithubRepository.updateMany({ where: { repositoryId, provenance: "installed", revokedAt: null, fullName: { not: fullName } }, data: { fullName } })).count;
  } catch (error) {
    console.warn("[GitHub webhook] Could not sync renamed repository mapping.", { repositoryId, error });
    return 0;
  }
}

async function updateRenamedPullRequestsIndividually(repositoryId: string, owner: string, repository: string): Promise<number> {
  const pullRequests = await prisma.taskPullRequest.findMany({ where: { githubRepositoryId: repositoryId, OR: [{ repositoryOwner: { not: owner } }, { repositoryName: { not: repository } }] }, select: { id: true, number: true } });
  const updates = await Promise.all(pullRequests.map(async (pr) => {
    try {
      await prisma.taskPullRequest.update({ where: { id: pr.id }, data: { repositoryOwner: owner, repositoryName: repository, url: `https://github.com/${owner}/${repository}/pull/${pr.number}` }, select: { id: true } });
      return 1;
    } catch (error) {
      console.warn("[GitHub webhook] Could not sync renamed pull request link.", { pullRequestId: pr.id, error });
      return 0;
    }
  }));
  return updates.reduce<number>((sum, count) => sum + count, 0);
}

async function syncRenamedPullRequests(repositoryId: string, owner: string, repository: string): Promise<number> {
  if (typeof prisma.$executeRaw === "function") {
    try {
      return await prisma.$executeRaw`
        UPDATE "TaskPullRequest"
        SET "repositoryOwner" = ${owner},
            "repositoryName" = ${repository},
            "url" = 'https://github.com/' || ${owner}::text || '/' || ${repository}::text || '/pull/' || "number"::text,
            "updatedAt" = NOW()
        WHERE "githubRepositoryId" = ${repositoryId}
          AND ("repositoryOwner" <> ${owner} OR "repositoryName" <> ${repository})
      `;
    } catch (error) {
      console.warn("[GitHub webhook] Could not bulk sync renamed pull request links.", { repositoryId, error });
    }
  }
  return updateRenamedPullRequestsIndividually(repositoryId, owner, repository);
}

export async function handleGithubLifecycleWebhook(
  event: "installation" | "installation_repositories" | "repository",
  payload: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const action = typeof payload.action === "string" ? payload.action : null;
  if (event === "installation" || event === "installation_repositories") {
    const installationId = isRecord(payload.installation) ? githubRepositoryId(payload.installation.id) : null;
    if (!installationId || !action) return { status: 400, body: { success: false, error: `Invalid ${event.replace("_", " ")} payload` } };
    if (action !== (event === "installation" ? "deleted" : "removed")) return { status: 200, body: { success: true, ignored: `Unsupported action: ${action}` } };
    const revokedAt = new Date();
    if (event === "installation") {
      const result = await prisma.$transaction(async (tx) => ({
        revokedInstallations: (await tx.githubInstallation.updateMany({ where: { id: installationId, revokedAt: null }, data: { revokedAt } })).count,
        revokedRepositories: (await tx.boardGithubRepository.updateMany({ where: { installationId, provenance: "installed", revokedAt: null }, data: { revokedAt } })).count,
      }));
      return { status: 200, body: { success: true, installationId, ...result } };
    }
    if (!Array.isArray(payload.repositories_removed)) return { status: 400, body: { success: false, error: "Invalid installation repositories payload" } };
    const ids = [...new Set(payload.repositories_removed.map((r) => (isRecord(r) ? githubRepositoryId(r.id) : null)).filter((id): id is string => id !== null))];
    const removed = ids.length ? (await prisma.boardGithubRepository.updateMany({ where: { installationId, provenance: "installed", revokedAt: null, repositoryId: { in: ids } }, data: { revokedAt } })).count : 0;
    return { status: 200, body: { success: true, installationId, removed } };
  }
  if (!isRecord(payload.repository) || !action) return { status: 400, body: { success: false, error: "Invalid repository payload" } };
  if (action !== "renamed" && action !== "transferred") return { status: 200, body: { success: true, ignored: `Unsupported action: ${action}` } };
  const repositoryId = githubRepositoryId(payload.repository.id);
  const fullName = typeof payload.repository.full_name === "string" ? payload.repository.full_name.toLowerCase() : "";
  if (!repositoryId || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(fullName)) return { status: 400, body: { success: false, error: "Invalid repository payload" } };
  if (payload.repository.fork === true) return { status: 200, body: { success: true, ignored: "Fork repository ignored" } };
  const [owner, repository] = fullName.split("/");
  const mappingSync = syncRenamedRepositoryMapping(repositoryId, fullName);
  const updatedPullRequests = await syncRenamedPullRequests(repositoryId, owner, repository).finally(() => mappingSync);
  const updatedRepositories = await mappingSync;
  return { status: 200, body: { success: true, repositoryId, updatedRepositories, updatedPullRequests } };
}
