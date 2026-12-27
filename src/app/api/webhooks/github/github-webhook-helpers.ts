import { createHmac, timingSafeEqual } from "node:crypto";
import type { RiskLevelValue } from "@/lib/mcp/tasks/contractFields";
import prisma from "@/lib/prisma";
import type { ProjectId, SectionId, TaskId, UserId } from "@/lib/ids";

export function verifyGithubSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !signatureHeader?.startsWith("sha256=")) {
    return false;
  }

  const expectedSignature =
    "sha256=" +
    createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

  if (
    Buffer.byteLength(signatureHeader) !== Buffer.byteLength(expectedSignature)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(signatureHeader, "utf8"),
    Buffer.from(expectedSignature, "utf8"),
  );
}

export function extractTicketId(input: {
  boardPrefix: string;
  title?: string | null;
  headRef?: string | null;
  body?: string | null;
}): string | null {
  const ticketPattern = /\b([A-Za-z][A-Za-z0-9]{1,9})-(\d+)\b/g;
  const boardPrefix = input.boardPrefix.trim().toUpperCase();

  for (const value of [input.headRef, input.title]) {
    for (const match of value?.matchAll(ticketPattern) ?? []) {
      if (match[1].toUpperCase() === boardPrefix) {
        return `${boardPrefix}-${match[2]}`;
      }
    }
  }

  const titleTicket = input.title?.match(/^\s*([A-Za-z][A-Za-z0-9]{1,9})-\d+\s+\[/);
  if (titleTicket && titleTicket[1].toUpperCase() !== boardPrefix) return null;

  const bodyPattern = /\b([A-Z][A-Z0-9]{1,9})-(\d+)(?![-\w])/g;
  for (const match of input.body?.matchAll(bodyPattern) ?? []) {
    if (match[1] === boardPrefix) {
      return `${boardPrefix}-${match[2]}`;
    }
  }

  return null;
}

export function chooseReviewSectionName(
  riskLevel: RiskLevelValue | null | undefined,
): "AI Review" | "Valentin Review" {
  return riskLevel === "High" ? "Valentin Review" : "AI Review";
}

export interface GithubPullRequestPayload {
  action: string;
  repository: {
    id: number;
    full_name: string;
    private: boolean;
    fork: boolean;
  };
  pull_request: {
    user: { id: number };
    id: number;
    number: number;
    title: string;
    body: string | null;
    html_url: string;
    author_association: string;
    merged: boolean;
    state: string;
    updated_at: string;
    head: {
      ref: string;
      sha: string;
    };
    base: {
      repo: {
        id: number;
        full_name: string;
      };
    };
  };
}

export interface GithubCheckSuitePayload {
  action: string;
  repository: {
    id: number;
    full_name: string;
    private: boolean;
    fork: boolean;
  };
  check_suite: {
    app: { id: number; name: string };
    head_sha: string;
    status: string;
    conclusion: string | null;
    updated_at: string;
    pull_requests: Array<{
      number: number;
      base: { repo: { full_name: string } };
    }>;
  };
}

export type WebhookTask = {
  id: number;
  projectId: ProjectId | number;
  userId: UserId | number;
  sectionId: SectionId | number | null;
  riskLevel: "Low" | "Medium" | "High" | null;
};

export const MERGED_PULL_REQUEST_SECTION = "QA" as const;
export type PullRequestTargetSection =
  | ReturnType<typeof chooseReviewSectionName>
  | typeof MERGED_PULL_REQUEST_SECTION
  | "In Progress"
  | null;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function repositoryParts(fullName: unknown) {
  if (typeof fullName !== "string") return null;
  const [owner, repository, ...extra] = fullName.toLowerCase().split("/");
  return owner && repository && extra.length === 0
    ? { owner, repository }
    : null;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function isValidCheckSuitePayload(rawSuite: unknown): boolean {
  return (
    isRecord(rawSuite) &&
    isRecord(rawSuite.app) &&
    typeof rawSuite.app.id === "number" &&
    typeof rawSuite.app.name === "string" &&
    typeof rawSuite.head_sha === "string" &&
    typeof rawSuite.status === "string" &&
    (rawSuite.conclusion === null ||
      typeof rawSuite.conclusion === "string") &&
    typeof rawSuite.updated_at === "string" &&
    Array.isArray(rawSuite.pull_requests) &&
    rawSuite.pull_requests.every(
      (pullRequest) =>
        isRecord(pullRequest) &&
        Number.isInteger(pullRequest.number) &&
        isRecord(pullRequest.base) &&
        isRecord(pullRequest.base.repo) &&
        typeof pullRequest.base.repo.full_name === "string",
    )
  );
}

export function isValidPullRequestPayload(rawPullRequest: unknown): boolean {
  return (
    isRecord(rawPullRequest) &&
    isRecord(rawPullRequest.user) &&
    typeof rawPullRequest.user.id === "number" &&
    Number.isSafeInteger(rawPullRequest.user.id) &&
    rawPullRequest.user.id > 0 &&
    Number.isInteger(rawPullRequest.id) &&
    Number.isInteger(rawPullRequest.number) &&
    typeof rawPullRequest.title === "string" &&
    (rawPullRequest.body === null ||
      typeof rawPullRequest.body === "string") &&
    typeof rawPullRequest.html_url === "string" &&
    typeof rawPullRequest.merged === "boolean" &&
    typeof rawPullRequest.state === "string" &&
    typeof rawPullRequest.updated_at === "string" &&
    isRecord(rawPullRequest.head) &&
    typeof rawPullRequest.head.ref === "string" &&
    typeof rawPullRequest.head.sha === "string" &&
    isRecord(rawPullRequest.base) &&
    isRecord(rawPullRequest.base.repo) &&
    Number.isInteger(rawPullRequest.base.repo.id) &&
    typeof rawPullRequest.base.repo.full_name === "string"
  );
}

const REVIEW_SECTION_NAMES = ["AI Review", "Valentin Review"] as const;

export function closedUnmergedSectionName(input: {
  currentSectionTitle: string | null | undefined;
  openPullRequestCount: number;
}): "In Progress" | null {
  const current = input.currentSectionTitle?.trim().toLowerCase();
  const inReview = REVIEW_SECTION_NAMES.some(
    (name) => name.toLowerCase() === current,
  );
  if (!inReview) return null;
  return input.openPullRequestCount === 0 ? "In Progress" : null;
}

export async function closedUnmergedTargetSection(input: {
  taskId: TaskId | number;
  sectionId: SectionId | number | null;
}): Promise<"In Progress" | null> {
  if (input.sectionId === null) return null;
  try {
    const [current, openPullRequestCount] = await Promise.all([
      prisma.section.findUnique({
        where: { id: input.sectionId },
        select: { section_title: true },
      }),
      prisma.taskPullRequest.count({
        where: { taskId: input.taskId, lifecycle: "open" },
      }),
    ]);
    return closedUnmergedSectionName({
      currentSectionTitle: current?.section_title,
      openPullRequestCount,
    });
  } catch (error) {
    console.warn(
      "[GitHub webhook] Could not resolve the review column of a task.",
      { taskId: input.taskId, error },
    );
    return null;
  }
}
