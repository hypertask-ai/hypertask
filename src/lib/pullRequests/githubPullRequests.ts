import type { BoardGithubRepositoryMapping } from "@/lib/github/boardConnections";

export type PullRequestLifecycle = "open" | "closed" | "merged";
export type PullRequestCheckState = "pending" | "passing" | "failing";
export type PullRequestDisplayState =
  | "open"
  | "checks_red"
  | "green"
  | "merged";

export interface ParsedGithubPullRequestUrl {
  owner: string;
  repository: string;
  number: number;
  url: string;
}

const GITHUB_NAME = /^[A-Za-z0-9_.-]+$/;

export function parseGithubPullRequestUrl(
  value: unknown,
): ParsedGithubPullRequestUrl | null {
  if (typeof value !== "string" || value.length > 500) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 4 || parts[2] !== "pull") return null;

  const [rawOwner, rawRepository, , rawNumber] = parts;
  if (!GITHUB_NAME.test(rawOwner) || !GITHUB_NAME.test(rawRepository)) {
    return null;
  }

  const number = Number(rawNumber);
  if (!Number.isSafeInteger(number) || number <= 0) return null;

  const owner = rawOwner.toLowerCase();
  const repository = rawRepository.toLowerCase();
  return {
    owner,
    repository,
    number,
    url: `https://github.com/${owner}/${repository}/pull/${number}`,
  };
}

const LEGACY_BOARD_15_PULL_REQUEST_AUTHOR_IDS = new Set([
  "3296316",
  "340644717",
  "49699333",
]);

const REPOSITORY_WRITE_ASSOCIATIONS = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

export function isAuthorizedPullRequestAuthor(
  boardId: number,
  authorId: number,
  mapping?: Pick<BoardGithubRepositoryMapping, "provenance"> | null,
  authorAssociation?: string | null,
): boolean {
  if (mapping?.provenance === "installed") {
    return REPOSITORY_WRITE_ASSOCIATIONS.has(authorAssociation ?? "");
  }
  return (
    boardId === 15 &&
    LEGACY_BOARD_15_PULL_REQUEST_AUTHOR_IDS.has(String(authorId))
  );
}

const CHECK_SUITE_STATUS_RANK: Record<string, number> = { queued: 1, requested: 1, waiting: 1, pending: 1, in_progress: 2, completed: 3 };

export function isStalePullRequestObservation(
  existing: { lifecycle: string; headSha: string | null; title: string; url: string; repositoryOwner?: string; repositoryName?: string; sourceUpdatedAt: Date | null },
  incoming: { lifecycle: PullRequestLifecycle; action: "opened" | "reopened" | "synchronize" | "closed"; headSha: string; title: string; url: string; repositoryOwner?: string; repositoryName?: string; sourceUpdatedAt: Date },
): boolean {
  if (existing.lifecycle === "merged" && incoming.lifecycle !== "merged") return true;
  if (!existing.sourceUpdatedAt) return false;
  const delta = incoming.sourceUpdatedAt.getTime() - existing.sourceUpdatedAt.getTime();
  if (delta !== 0) return delta < 0;
  if (existing.lifecycle !== "merged" && incoming.lifecycle === "merged") return false;
  if (existing.lifecycle === "open" && incoming.lifecycle === "closed") return false;
  if (existing.lifecycle === "closed" && incoming.lifecycle === "open") return incoming.action !== "reopened";
  const repoChanged = existing.repositoryOwner !== undefined && incoming.repositoryOwner !== undefined && (existing.repositoryOwner !== incoming.repositoryOwner || existing.repositoryName !== incoming.repositoryName);
  const metadataChanged = incoming.title !== existing.title || incoming.url !== existing.url || repoChanged;
  return existing.lifecycle === "open" && incoming.lifecycle === "open"
    ? incoming.action === "opened" || (incoming.headSha === existing.headSha && !metadataChanged)
    : !metadataChanged;
}

export function isStaleCheckSuiteObservation(
  existing: { headSha: string; sourceUpdatedAt: Date; status?: string; conclusion?: string | null } | null,
  incoming: { headSha: string; sourceUpdatedAt: Date; status?: string; conclusion?: string | null },
): boolean {
  if (!existing || existing.headSha !== incoming.headSha) return false;
  const delta = incoming.sourceUpdatedAt.getTime() - existing.sourceUpdatedAt.getTime();
  if (delta !== 0) return delta < 0;
  const [eRank, iRank] = [CHECK_SUITE_STATUS_RANK[existing.status ?? ""] ?? 0, CHECK_SUITE_STATUS_RANK[incoming.status ?? ""] ?? 0];
  return iRank <= eRank && !(iRank === eRank && incoming.status === "completed" && !existing.conclusion && Boolean(incoming.conclusion));
}

export function checkStateFromSuites(
  suites: Array<{ status: string; conclusion: string | null }>,
): PullRequestCheckState {
  const failureConclusions = new Set([
    "action_required",
    "cancelled",
    "failure",
    "stale",
    "startup_failure",
    "timed_out",
  ]);
  if (
    suites.some(
      (suite) =>
        suite.status === "completed" &&
        suite.conclusion !== null &&
        failureConclusions.has(suite.conclusion),
    )
  ) {
    return "failing";
  }
  if (
    suites.length > 0 &&
    suites.every(
      (suite) =>
        suite.status === "completed" &&
        ["neutral", "skipped", "success"].includes(suite.conclusion ?? ""),
    )
  ) {
    return "passing";
  }
  return "pending";
}

export function derivePullRequestDisplayState(
  lifecycle: PullRequestLifecycle,
  checkState: PullRequestCheckState | null,
): PullRequestDisplayState {
  if (lifecycle === "merged") return "merged";
  if (lifecycle === "closed" || checkState === "failing") {
    return "checks_red";
  }
  if (checkState === "passing") return "green";
  return "open";
}
