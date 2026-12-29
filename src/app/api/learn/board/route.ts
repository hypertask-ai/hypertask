import { prepareAgentScope, withAgentScopeRequest } from "@/lib/auth/agentScope";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { NextRequest, NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/getSessionUser";
import { provisionLearnBoard } from "@/lib/demo/provisionGuest";
import prisma from "@/lib/prisma";
import { getProjectWhere, projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  ensureLearnTutorialInbox,
  type LearnTutorialInboxTarget,
  validateLearnTutorialInboxTargets,
} from "@/utils/controllers/tutorial/ensureLearnTutorialInbox";
import {
  KEYBOARD_SHORTCUT_TUTORIAL_ENABLED,
} from "@/lib/tutorial/keyboardShortcutTutorial";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";

export const runtime = "nodejs";
export const maxDuration = 30;

const databaseIdSchema = z.number().int().positive().max(2147483647);
const learnBodySchema = z.object({
  returnBoardId: databaseIdSchema.optional(),
  tutorialInboxTargets: z.array(z.object({
    notificationId: databaseIdSchema,
    taskId: databaseIdSchema,
  }).passthrough()).optional(),
  tutorialInboxArchivedNotificationIds: z.array(databaseIdSchema).optional(),
});

const BOARD_TITLE = "Learn Hypertask";
const TUTORIAL_COLUMN_TITLE = "Ready to ship";

const tutorialBoardUrl = (
  projectId: ProjectId,
  tutorialInboxTargets: LearnTutorialInboxTarget[],
  returnBoardId: number | null,
) =>
  `/project?id=${projectId}&tutorial=1&tutorialInbox=${tutorialInboxTargets
    .map(({ notificationId, taskId }) => `${notificationId}:${taskId}`)
    .join(",")}${returnBoardId ? `&tutorialReturn=${returnBoardId}` : ""}`;

const nextTutorialColumnTitle = (titles: string[]) => {
  const existing = new Set(titles.map((title) => title.trim().toLowerCase()));
  let candidate: string;
  do {
    const runSuffix = randomUUID()
      .replaceAll("-", "")
      .slice(0, 6)
      .toUpperCase();
    candidate = `${TUTORIAL_COLUMN_TITLE} ${runSuffix}`;
  } while (existing.has(candidate.toLowerCase()));
  return candidate;
};

export async function POST(request: NextRequest) {
  return withAgentScopeRequest(request, () => learnBoard(request));
}

async function learnBoard(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to start the tutorial" },
      { status: 401 },
    );
  }

  if (!KEYBOARD_SHORTCUT_TUTORIAL_ENABLED) {
    return NextResponse.json(
      { error: "The keyboard shortcuts tutorial is temporarily unavailable" },
      { status: 410 },
    );
  }

  await prepareAgentScope(session.userId, session.agentId);

  const parsedBody: unknown = await request.json().catch((error: unknown) => {
    console.warn("[learn/board] Could not parse request body", error instanceof Error ? error.name : "unknown");
    return undefined;
  });
  const parsed = learnBodySchema.safeParse(parsedBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const error = issue.path[0] === "returnBoardId"
      ? "Invalid tutorial return board"
      : issue.path[0] === "tutorialInboxTargets"
        ? "Invalid tutorial inbox context"
        : issue.path[0] === "tutorialInboxArchivedNotificationIds"
          ? "Invalid tutorial inbox archive context"
          : "Invalid tutorial bootstrap request";
    return NextResponse.json(
      { error },
      { status: parsedBody === undefined || issue.code === "too_big" ? 400 : 422 },
    );
  }
  const requestedReturnBoardId = parsed.data.returnBoardId ?? null;
  const requestedTargets = parsed.data.tutorialInboxTargets ?? null;
  const rawArchivedNotificationIds = parsed.data.tutorialInboxArchivedNotificationIds;
  const requestedArchivedNotificationIds = rawArchivedNotificationIds ?? null;
  if (
    rawArchivedNotificationIds !== undefined &&
    (requestedArchivedNotificationIds === null ||
      new Set(requestedArchivedNotificationIds).size !==
        requestedArchivedNotificationIds.length ||
      requestedTargets === null ||
      requestedArchivedNotificationIds.some(
        (notificationId) =>
          !requestedTargets.some(
            (target) => target.notificationId === notificationId,
          ),
      ))
  ) {
    return NextResponse.json(
      { error: "Invalid tutorial inbox archive context" },
      { status: 422 },
    );
  }

  const existingBoard = await prisma.project.findFirst({
    where: {
      ownerId: session.userId,
      status: "Normal",
      title: BOARD_TITLE,
      AND: [projectContentAccessWhere(session.userId, session.agentId, session.teamScope)],
    },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  try {
    let projectId = existingBoard?.id;
    if (!projectId) {
      const membership = await prisma.member_Team.findFirst({
        where: { userId: session.userId, status: "Accepted" },
        orderBy: { acceptedAt: "asc" },
        select: { googleAccountId: true, teamId: true },
      });
      if (!membership) {
        return NextResponse.json(
          { error: "Could not find a workspace for your tutorial board" },
          { status: 422 },
        );
      }

      const board = await provisionLearnBoard({
        userId: session.userId as UserId,
        googleAccountId: membership.googleAccountId,
        teamId: membership.teamId as TeamId,
      });
      projectId = board.projectId;
    }
    const returnBoard =
      requestedReturnBoardId && requestedReturnBoardId !== projectId
        ? await prisma.project.findFirst({
            where: {
              id: requestedReturnBoardId,
              status: "Normal",
              ...getProjectWhere(session.userId),
              AND: [getProjectWhere(session.userId, session.agentId, session.teamScope)],
            },
            select: { id: true },
          })
        : null;
    const [existingColumnTitles, tutorialInboxTargets] = await Promise.all([
      prisma.section.findMany({
        where: { deleted: false, projectId },
        orderBy: { ranking: "asc" },
        select: { section_title: true },
      }),
      requestedTargets
        ? validateLearnTutorialInboxTargets({
            archivedNotificationIds: requestedArchivedNotificationIds ?? [],
            projectId,
            targets: requestedTargets,
            userId: session.userId,
          })
        : ensureLearnTutorialInbox({
            projectId,
            userId: session.userId,
          }),
    ]);
    const tutorialColumnTitle = nextTutorialColumnTitle(
      existingColumnTitles.map(({ section_title }) => section_title),
    );
    if (!tutorialInboxTargets) {
      return NextResponse.json(
        { error: "Tutorial inbox context is no longer valid" },
        { status: 422 },
      );
    }
    return NextResponse.json({
      boardUrl: tutorialBoardUrl(
        projectId as ProjectId,
        tutorialInboxTargets,
        returnBoard?.id ?? null,
      ),
      projectId,
      returnBoardId: returnBoard?.id ?? null,
      tutorialColumnTitle,
      tutorialInboxTargets,
    });
  } catch (error) {
    console.error("learn board provisioning failed", error);
    return NextResponse.json(
      { error: "Could not prepare your tutorial board" },
      { status: 500 },
    );
  }
}
