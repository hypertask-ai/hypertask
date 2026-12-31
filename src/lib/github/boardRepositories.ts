import { createHash } from "node:crypto";

import type { BoardGithubRepository, GithubInstallation, Prisma } from "@prisma/client";

import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";

import { listInstallationRepositories, type GithubInstallationRepository } from "./appApi";
import { findBoardGithubAdmin } from "./installAuthority";
import { GithubRequestError } from "./userApi";

type BoardGithubDatabase = Pick<Prisma.TransactionClient, "project" | "githubInstallation" | "boardGithubRepository">;
type Dependencies = { prisma?: typeof prisma; fetcher?: typeof fetch; allowedTeamId?: string | null };
type LiveRepository = GithubInstallationRepository & { installationId: string };

export class BoardGithubSettingsError extends Error {
  constructor(
    public readonly status: number,
    public readonly error: string,
    public readonly repositoryIds?: string[],
  ) {
    super(error);
  }
}

async function requireBoardAdmin(userId: UserId, projectId: ProjectId, db: BoardGithubDatabase, allowedTeamId?: string | null) {
  const [boardResult, adminResult] = await Promise.allSettled([
    db.project.findUnique({ where: { id: projectId }, select: { id: true, status: true } }),
    findBoardGithubAdmin(userId, projectId, db),
  ]);
  if (boardResult.status === "rejected") throw boardResult.reason;
  const board = boardResult.value;
  if (!board || board.status !== "Normal") throw new BoardGithubSettingsError(404, "not_found");
  if (adminResult.status === "rejected") throw adminResult.reason;
  const admin = adminResult.value;
  if (!admin) throw new BoardGithubSettingsError(403, "board_access_denied");
  if (allowedTeamId && admin.teamId !== allowedTeamId) throw new BoardGithubSettingsError(403, "board_access_denied");
  return admin;
}

function repositoryVersion(rows: BoardGithubRepository[]): string {
  return createHash("sha256").update(JSON.stringify(
    rows.filter((row) => row.provenance === "installed")
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((row) => [row.id, row.repositoryId, row.fullName, row.installationId, row.activatedAt, row.revokedAt]),
  )).digest("hex");
}

async function liveRepositories(installations: GithubInstallation[], fetcher: typeof fetch) {
  const results = await Promise.all(installations.map(async ({ id }) => {
    try {
      const repositories: LiveRepository[] = (await listInstallationRepositories(id, fetcher)).map((r) => ({ ...r, installationId: id }));
      return { id, repositories, outcome: "listed" as const };
    } catch (error) {
      const uninstalled = error instanceof GithubRequestError && error.status === 404;
      return { id, repositories: [], outcome: uninstalled ? "uninstalled" as const : "unavailable" as const };
    }
  }));
  return {
    repositories: results.flatMap((result) => result.repositories),
    uninstalledIds: results.filter((result) => result.outcome === "uninstalled").map((result) => result.id),
    githubUnavailable: results.some((result) => result.outcome === "unavailable"),
  };
}

async function readBoardSettings(
  userId: UserId,
  projectId: ProjectId,
  teamId: TeamId,
  db: BoardGithubDatabase,
  fetcher: typeof fetch,
) {
  let [rows, installations] = await Promise.all([
    db.boardGithubRepository.findMany({ where: { projectId } }),
    db.githubInstallation.findMany({ where: { teamId, revokedAt: null }, orderBy: { id: "asc" } }),
  ]);
  let connected = rows.filter((row) => row.revokedAt === null);
  let mine = installations.filter((installation) => installation.installedByUserId === userId);
  const needed = installations.filter((installation) =>
    installation.installedByUserId === userId || connected.some((row) => row.installationId === installation.id),
  );
  const { repositories: live, uninstalledIds, githubUnavailable } = await liveRepositories(needed, fetcher);
  if (uninstalledIds.length > 0) {
    const revokedAt = new Date();
    const dead = new Set(uninstalledIds);
    await Promise.all([
      db.githubInstallation.updateMany?.({ where: { id: { in: uninstalledIds }, revokedAt: null }, data: { revokedAt } }),
      db.boardGithubRepository.updateMany?.({ where: { installationId: { in: uninstalledIds }, provenance: "installed", revokedAt: null }, data: { revokedAt } }),
    ]);
    installations = installations.filter((installation) => !dead.has(installation.id));
    mine = installations.filter((installation) => installation.installedByUserId === userId);
    rows = rows.map((row) => row.provenance === "installed" && row.revokedAt === null && row.installationId && dead.has(row.installationId) ? { ...row, revokedAt } : row);
  }
  rows = await Promise.all(rows.map(async (row) => {
    const match = row.provenance === "installed" && row.revokedAt === null && row.repositoryId ? live.find((repo) => repo.id === row.repositoryId && repo.installationId === row.installationId) : undefined;
    if (!match || match.fullName === row.fullName) return row;
    try { await db.boardGithubRepository.updateMany?.({ where: { id: row.id, revokedAt: null }, data: { fullName: match.fullName } }); return { ...row, fullName: match.fullName }; }
    catch { return row; }
  }));
  connected = rows.filter((row) => row.revokedAt === null);
  const candidates = live.filter((repository) =>
    !repository.isFork &&
    mine.some((installation) => installation.id === repository.installationId) &&
    !connected.some((row) => row.repositoryId === repository.id || row.fullName === repository.fullName),
  );
  const reservations = candidates.length > 0 ? await db.boardGithubRepository.findMany({
    where: {
      revokedAt: null,
      projectId: { not: projectId },
      OR: [
        { repositoryId: { in: candidates.map((repository) => repository.id) } },
        { fullName: { in: candidates.map((repository) => repository.fullName) } },
      ],
    },
  }) : [];
  const seen = new Set<string>();
  return {
    projectId,
    version: repositoryVersion(rows),
    canConnect: mine.length > 0,
    installations: installations.map((installation) => ({
      id: installation.id,
      accountLogin: installation.accountLogin,
      accountType: installation.accountType,
      installedByMe: installation.installedByUserId === userId,
    })),
    connected: connected.map((row) => ({
      repositoryId: row.repositoryId,
      fullName: row.fullName,
      provenance: row.provenance,
      installationId: row.installationId,
      isPrivate: row.provenance === "legacy" ? null : live.find((repository) =>
        repository.id === row.repositoryId && repository.installationId === row.installationId,
      )?.isPrivate ?? null,
    })),
    available: candidates.filter((repository) => {
      if (seen.has(repository.id)) return false;
      seen.add(repository.id);
      return true;
    }).map((repository) => ({
      repositoryId: repository.id,
      fullName: repository.fullName,
      installationId: repository.installationId,
      isPrivate: repository.isPrivate,
      onOtherBoard: reservations.some((row) => row.repositoryId === repository.id || row.fullName === repository.fullName),
    })),
    githubUnavailable,
  };
}

export async function getBoardGithubSettings(userId: UserId, projectId: ProjectId, deps: Dependencies = {}) {
  const db = deps.prisma ?? prisma;
  const admin = await requireBoardAdmin(userId, projectId, db, deps.allowedTeamId);
  return readBoardSettings(userId, projectId, admin.teamId as TeamId, db, deps.fetcher ?? fetch);
}

function parseSelection(body: unknown): { repositoryIds: string[]; version: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BoardGithubSettingsError(400, "invalid");
  const { repositoryIds, version } = body as Record<string, unknown>;
  if (
    !Array.isArray(repositoryIds) || repositoryIds.length > 50 ||
    repositoryIds.some((id) => typeof id !== "string" || !/^[1-9][0-9]{0,19}$/.test(id)) ||
    new Set(repositoryIds).size !== repositoryIds.length ||
    typeof version !== "string" || version.length === 0 || version.length > 256
  ) {
    throw new BoardGithubSettingsError(400, "invalid");
  }
  return { repositoryIds: repositoryIds as string[], version };
}

export async function saveBoardGithubRepositories(
  userId: UserId,
  projectId: ProjectId,
  body: unknown,
  deps: Dependencies = {},
) {
  const db = deps.prisma ?? prisma;
  const fetcher = deps.fetcher ?? fetch;
  const admin = await requireBoardAdmin(userId, projectId, db, deps.allowedTeamId);
  const selection = parseSelection(body);
  const rows = await db.boardGithubRepository.findMany({ where: { projectId } });
  if (repositoryVersion(rows) !== selection.version) throw new BoardGithubSettingsError(409, "stale");
  const current = rows.filter((row) => row.provenance === "installed" && row.revokedAt === null);
  const addedIds = selection.repositoryIds.filter((id) => !current.some((row) => row.repositoryId === id));
  let additions: LiveRepository[] = [];
  if (addedIds.length > 0) {
    const installations = await db.githubInstallation.findMany({
      where: { teamId: admin.teamId, revokedAt: null, installedByUserId: userId },
    });
    if (installations.length === 0) throw new BoardGithubSettingsError(403, "not_installer");
    const liveResult = await liveRepositories(installations, fetcher);
    const live = liveResult.repositories;
    const missing = addedIds.filter((id) => !live.some((repository) => repository.id === id && !repository.isFork));
    if (missing.length > 0) {
      if (liveResult.githubUnavailable) throw new BoardGithubSettingsError(503, "github_unavailable");
      throw new BoardGithubSettingsError(403, "repo_not_installed", missing);
    }
    additions = addedIds.map((id) => live.find((repository) => repository.id === id && !repository.isFork)!);
    const legacyConflicts = additions.filter((repository) => rows.some((row) =>
      row.revokedAt === null && row.provenance === "legacy" && row.fullName === repository.fullName,
    )).map((repository) => repository.id);
    if (legacyConflicts.length > 0) throw new BoardGithubSettingsError(409, "already_connected", legacyConflicts);
  }
  try {
    await db.$transaction(async (tx) => {
      const [authorizedResult, latestResult] = await Promise.allSettled([
        requireBoardAdmin(userId, projectId, tx, deps.allowedTeamId),
        tx.boardGithubRepository.findMany({ where: { projectId } }),
      ]);
      if (authorizedResult.status === "rejected") throw authorizedResult.reason;
      const authorized = authorizedResult.value;
      if (authorized.teamId !== admin.teamId) throw new BoardGithubSettingsError(403, "board_access_denied");
      if (latestResult.status === "rejected") throw latestResult.reason;
      if (repositoryVersion(latestResult.value) !== selection.version) throw new BoardGithubSettingsError(409, "stale");
      if (additions.length > 0) {
        const [installations, reservations] = await Promise.all([
          tx.githubInstallation.findMany({
            where: { teamId: authorized.teamId, revokedAt: null, installedByUserId: userId },
          }),
          tx.boardGithubRepository.findMany({
            where: {
              revokedAt: null,
              projectId: { not: projectId },
              OR: [
                { repositoryId: { in: addedIds } },
                { fullName: { in: additions.map((repository) => repository.fullName) } },
              ],
            },
          }),
        ]);
        if (installations.length === 0) throw new BoardGithubSettingsError(403, "not_installer");
        const missing = additions.filter((repository) => !installations.some((installation) =>
          installation.id === repository.installationId,
        )).map((repository) => repository.id);
        if (missing.length > 0) throw new BoardGithubSettingsError(403, "repo_not_installed", missing);
        const conflicts = additions.filter((repository) => reservations.some((row) =>
          row.repositoryId === repository.id || row.fullName === repository.fullName,
        )).map((repository) => repository.id);
        if (conflicts.length > 0) throw new BoardGithubSettingsError(409, "repo_on_other_board", conflicts);
      }
      const revokeUnselected = () => tx.boardGithubRepository.updateMany({
        where: { projectId, provenance: "installed", revokedAt: null, repositoryId: { notIn: selection.repositoryIds } },
        data: { revokedAt: new Date() },
      });
      const createAdditions = () => additions.map((repository) => tx.boardGithubRepository.create({
        data: {
          projectId,
          repositoryId: repository.id,
          fullName: repository.fullName,
          installationId: repository.installationId,
          provenance: "installed",
        },
      }));
      const reusesCurrentName = additions.some((repository) => current.some((row) => row.fullName === repository.fullName));
      if (reusesCurrentName) {
        await revokeUnselected();
        await Promise.all(createAdditions());
      } else {
        await Promise.all([revokeUnselected(), ...createAdditions()]);
      }
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error instanceof BoardGithubSettingsError) throw error;
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code === "P2034") throw new BoardGithubSettingsError(409, "stale");
    if (code === "P2002") throw new BoardGithubSettingsError(409, "repo_on_other_board", addedIds);
    throw error;
  }
  return getBoardGithubSettings(userId, projectId, deps);
}
