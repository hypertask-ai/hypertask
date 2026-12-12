import { createHmac, timingSafeEqual } from "node:crypto";
import type { RiskLevelValue } from "@/lib/mcp/tasks/contractFields";
import prisma from "@/lib/prisma";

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
  taskId: number;
  sectionId: number | null;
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
