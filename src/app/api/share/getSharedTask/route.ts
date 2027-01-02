import { NextResponse } from "next/server";
import { z } from "zod";
import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import {
  checkIfBoardMember,
  isShareLinkLive,
} from "@/utils/controllers/tasks/getSharedTask";

export const runtime = "nodejs";

const shareIdSchema = z.tuple([z.string().min(1)]);

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = shareIdSchema.safeParse(new URL(request.url).searchParams.getAll("shareId"));
  if (!parsed.success) return NextResponse.json({}, { status: 400 });
  const [shareId] = parsed.data;
  try {
    const taskShared = await prisma.taskSharing.findUnique({
      relationLoadStrategy: "join",
      where: { id: shareId },
      select: {
        id: true,
        shareType: true,
        expired: true,
        expiredAt: true,
        task: { select: { projectId: true, uniqueIndex: true, status: true } },
      },
    });

    if (!taskShared || !isShareLinkLive(taskShared)) return NextResponse.json({}, { status: 400 });

    if (taskShared.shareType === "Domain") {
      const session = await getSessionUser(request.headers);
      if (
        !session ||
        (await checkIfBoardMember(session.userId, taskShared.task.projectId)) !== 200
      ) {
        return NextResponse.json({}, { status: 403 });
      }
    }

    return NextResponse.json({
      taskShared: {
        id: taskShared.id,
        shareType: taskShared.shareType,
        projectId: taskShared.task.projectId,
        task: { uniqueIndex: taskShared.task.uniqueIndex },
      },
    });
  } catch (error) {
    console.error("[share/getSharedTask] request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({}, { status: 400 });
  }
}

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
