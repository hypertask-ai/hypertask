import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9045_JEV_INBOX_TRIAGE_FLAG } from "@/lib/flags/definitions/htpr-9045-jev-inbox-triage";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import {
  broadcastInboxChange,
  socketIdFromHeader,
} from "@/lib/realtime/server";
import {
  evaluateInboxZero,
  loadActiveInboxZeroNotifications, // trufflehog:ignore
  loadInboxZeroDoneTitlesByProject,
  parseInboxZeroRules,
  withoutJevTriage,
} from "@/utils/controllers/notifications/inboxZero";
import type { UserId } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const inboxZeroExecuteBodySchema = z.object({
  rules: z.object({
    threshold: z.number(),
    categories: z.record(z.string(), z.boolean()),
    keep: z.record(z.string(), z.boolean()),
    safeUpdates: z
      .object({
        taskIds: z.array(z.number()),
        agentOnly: z.boolean(),
      })
      .optional(),
    jevNotificationIds: z.array(z.number()).optional(),
  }),
  previewVersion: z.string().optional(),
});

const loadPreview = async (
  userId: UserId,
  rules: NonNullable<ReturnType<typeof parseInboxZeroRules>>,
  db: Pick<Prisma.TransactionClient, "notification" | "section">,
  now: Date
) => {
  const jevOnPromise = isFeatureEnabled(HTPR_9045_JEV_INBOX_TRIAGE_FLAG, userId);
  const loadNotifications = (includeContext: boolean) =>
    loadActiveInboxZeroNotifications(userId, db, undefined, includeContext);
  const [jevOn, notifications] = await Promise.all([
    jevOnPromise,
    rules.safeUpdates ? loadNotifications(true) : jevOnPromise.then(loadNotifications),
  ]);
  const doneTitlesByProject = await loadInboxZeroDoneTitlesByProject(
    notifications,
    db
  );
  return evaluateInboxZero(
    notifications,
    userId,
    jevOn ? rules : withoutJevTriage(rules),
    now,
    doneTitlesByProject,
    true
  );
};

const publicPreview = (
  preview: Awaited<ReturnType<typeof loadPreview>>
) => {
  const { notificationIds: _notificationIds, ...result } = preview;
  return result;
};

const previewChanged = async (
  userId: UserId,
  rules: NonNullable<ReturnType<typeof parseInboxZeroRules>>
) => {
  const preview = await loadPreview(userId, rules, prisma, new Date());
  return NextResponse.json(
    {
      message: "Inbox changed. Review the updated preview and confirm again.",
      preview: publicPreview(preview),
    },
    { status: 409 }
  );
};

export async function POST(request: Request) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const parsed = inboxZeroExecuteBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn("[inbox-zero execute] Could not parse the request body", error instanceof Error ? error.name : "unknown");
      return null;
    })
  );
  if (!parsed.success) {
    return NextResponse.json({ message: "Invalid Inbox Zero rules" }, { status: 400 });
  }

  const rules = parseInboxZeroRules(parsed.data.rules);
  if (!rules) {
    return NextResponse.json({ message: "Invalid Inbox Zero rules" }, { status: 400 });
  }
  if (rules.safeUpdates) {
    return NextResponse.json({ message: "Archive safe is unavailable" }, { status: 404 });
  }
  const requestedPreviewVersion = parsed.data.previewVersion ?? null;
  if (!requestedPreviewVersion) {
    return previewChanged(session.userId as UserId, rules);
  }

  const archivedAt = new Date();
  let result:
    | { kind: "changed"; preview: ReturnType<typeof publicPreview> }
    | {
        kind: "archived";
        notificationIds: number[];
        archivedItemCount: number;
      };
  try {
    result = await prisma.$transaction(
      async (transaction) => {
        const preview = await loadPreview(
          session.userId as UserId,
          rules,
          transaction,
          archivedAt
        );
        if (preview.previewVersion !== requestedPreviewVersion) {
          return { kind: "changed" as const, preview: publicPreview(preview) };
        }

        if (preview.notificationIds.length === 0) {
          return {
            kind: "archived" as const,
            notificationIds: [],
            archivedItemCount: 0,
          };
        }

        await transaction.notification.updateMany({
          where: {
            id: { in: preview.notificationIds },
            userId: session.userId,
            agentId: null,
            status: "Normal",
            archivedAt: null,
          },
          data: {
            status: "Archive",
            archivedAt,
          },
        });

        const archived = await transaction.notification.findMany({
          where: {
            id: { in: preview.notificationIds },
            userId: session.userId,
            agentId: null,
            status: "Archive",
            archivedAt,
          },
          select: { id: true },
        });
        return {
          kind: "archived" as const,
          notificationIds: archived.map(({ id }) => id),
          archivedItemCount: preview.totalToArchive,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    ) {
      return previewChanged(session.userId as UserId, rules);
    }
    throw error;
  }

  if (result.kind === "changed") {
    return NextResponse.json(
      {
        message: "Inbox changed. Review the updated preview and confirm again.",
        preview: result.preview,
      },
      { status: 409 }
    );
  }

  const { notificationIds } = result;

  if (notificationIds.length > 0) {
    const excludeSocketId = socketIdFromHeader(request.headers.get("x-socket-id"));
    void broadcastInboxChange(
      session.userId as UserId,
      { originUserId: session.userId as UserId },
      excludeSocketId
    );
  }

  return NextResponse.json({
    archivedCount: notificationIds.length,
    archivedItemCount: result.archivedItemCount,
    notificationIds,
  });
}
