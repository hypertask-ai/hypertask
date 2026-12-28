import type { UserId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import {
  broadcastInboxChange,
  socketIdFromHeader,
} from "@/lib/realtime/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const inboxZeroUndoBodySchema = z.object({
  notificationIds: z.array(z.unknown()),
});

export async function POST(request: Request) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const parsed = inboxZeroUndoBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn("[inbox-zero undo] Could not parse the request body", error instanceof Error ? error.name : "unknown");
      return null;
    })
  );
  if (!parsed.success) {
    return NextResponse.json(
      { message: "notificationIds must be an array" },
      { status: 400 }
    );
  }

  const notificationIds = Array.from(
    new Set(
      parsed.data.notificationIds.filter(
        (id): id is number => Number.isInteger(id) && Number(id) > 0
      )
    )
  );
  if (notificationIds.length === 0) {
    return NextResponse.json({ restoredCount: 0, notificationIds: [] });
  }

  const restored = await prisma.$transaction(async (transaction) => {
    const restorable = await transaction.notification.findMany({
      where: {
        id: { in: notificationIds },
        userId: session.userId,
        type: { not: "AgentBoardAccessRequest" },
        status: "Archive",
      },
      select: { id: true },
    });
    const restorableIds = restorable.map(({ id }) => id);
    if (restorableIds.length === 0) return [];

    await transaction.notification.updateMany({
      where: {
        id: { in: restorableIds },
        userId: session.userId,
        type: { not: "AgentBoardAccessRequest" },
        status: "Archive",
      },
      data: {
        status: "Normal",
        archivedAt: null,
      },
    });

    return restorable;
  });

  if (restored.length > 0) {
    const excludeSocketId = socketIdFromHeader(request.headers.get("x-socket-id"));
    void broadcastInboxChange(
      session.userId as UserId,
      { originUserId: session.userId as UserId },
      excludeSocketId
    );
  }

  return NextResponse.json({
    restoredCount: restored.length,
    notificationIds: restored.map(({ id }) => id),
  });
}
