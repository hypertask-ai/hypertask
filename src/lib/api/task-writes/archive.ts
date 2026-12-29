import type { AgentId, UserId } from "@/lib/ids";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseCookies } from "better-auth/cookies";
import { taskWriteRoute, type TaskWriteRoute } from "./route";
import prisma from "@/lib/prisma";
import sendNotificationForTask from "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove";
import createArchiveActivity from "@/utils/controllers/activities/createArchiveActivity";
import { IUser } from "@/models/model";
import { cancelDueDateJob } from "@/utils/controllers/tasks/duedateQueue";
import { updateTaskSingle } from "@/utils/controllers/tasks/single";
import { broadcastInboxForTask } from "@/utils/controllers/notifications/broadcastInboxForTask";
import {
  broadcastBoardChange,
  broadcastTaskChange,
} from "@/lib/realtime/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import { resolveActingAgent } from "@/lib/auth/resolveActingAgent";

const archiveStatus = z.enum(["Archive", "Normal"]);

const route = taskWriteRoute({
  schema: z.custom<Record<string, any>>((body) => {
    const fields = body as { taskId?: unknown; status?: unknown } | null | undefined;
    return !!(fields?.taskId && fields?.status);
  }),
  validationMessage: "Missing required field",
  operation: async ({ taskId, status, agentId, column }, session, request) => {
    const target = z.object({ projectId: z.number().int().positive(), sectionId: z.number().int().positive() }).optional().safeParse(column);
    if (!target.success) return NextResponse.json({ message: "Invalid column" }, { status: 400 });
    const parsedStatus = archiveStatus.safeParse(status);
    if (!parsedStatus.success) return NextResponse.json({ message: "Invalid status" }, { status: 400 });
    const newStatus = parsedStatus.data;
    if (target.data && newStatus !== "Archive") {
      return NextResponse.json({ message: "Column archive is unavailable" }, { status: 403 });
    }
    const actingUserId = session.userId;
    const signedSession = verifySession(request.cookies ? request.cookies[SESSION_COOKIE] : parseCookies(request.headers.get("cookie") ?? "").get(SESSION_COOKIE));

    const actingAgent = resolveActingAgent({
      sessionAgentId: signedSession?.agentId as AgentId | undefined ?? null,
      bodyAgentId: agentId,
    });
    if (!actingAgent.ok) {
      return NextResponse.json({ message: actingAgent.message }, { status: actingAgent.status });
    }

    const [sessionUser, agent] = await Promise.all([
      prisma.user.findUnique({
        where: { id: actingUserId },
        select: { displayName: true, photoURL: true, email: true },
      }),
      actingAgent.agentId
        ? prisma.agent.findFirst({
            where: {
              id: actingAgent.agentId,
              userId: actingUserId,
              revokedAt: null,
            },
            select: { id: true, userId: true, displayName: true, photoURL: true },
          })
        : Promise.resolve(null),
    ]);
    if (actingAgent.agentId && !agent) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
    if (!sessionUser) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: { status: true },
    });
    if (!task) {
      return NextResponse.json({ message: "Task not found" }, { status: 404 });
    }
    if (task.status !== "Normal" && task.status !== "Archive") {
      return NextResponse.json({ message: "Task is deleted" }, { status: 400 });
    }

    const user = {
      id: actingUserId,
      displayName: sessionUser.displayName ?? "",
      photoURL: sessionUser.photoURL ?? undefined,
      email: sessionUser.email ?? undefined,
    };

    const now = new Date();
    const newTask = {
      id: taskId,
      status: newStatus,
      archivedAt: newStatus === "Archive" ? now : null,
      updatedAt: now,
      ...(newStatus === "Archive" ? { dueDate: null } : {}),
    };

    const { status: writeStatus, json: updatedTask }: any = await updateTaskSingle(
      newTask,
      user as unknown as IUser,
      agent?.id ?? null, {
        teamScope: session.teamScope,
        ...(target.data ? { expectedProjectId: target.data.projectId, expectedSectionId: target.data.sectionId, expectedStatus: "Normal" } : {}),
      }
    );

    if (writeStatus !== 200) {
      return NextResponse.json(updatedTask, { status: writeStatus });
    }

    if (newStatus === "Archive") {
      await cancelDueDateJob(taskId, updatedTask.projectId);
    }

    void broadcastInboxForTask(taskId);

    await createArchiveActivity({
      taskId,
      fromUserId: user.id,
      fromUserDisplayName: user.displayName,
      fromUser: user as unknown as IUser,
      newStatus,
      fromAgent: agent,
    });

    if (newStatus === "Archive") {
      sendNotificationForTask(
        user.id,
        "TaskArchived",
        taskId,
        updatedTask.projectId,
        agent?.id ?? null
      );
    }

    void broadcastBoardChange(updatedTask?.projectId, { originUserId: user.id as UserId });
    void broadcastTaskChange(updatedTask?.id ?? taskId, {
      originUserId: user.id as UserId,
    });

    return NextResponse.json(updatedTask, { status: 200 });
  },
});

export const POST: TaskWriteRoute = async (request, session) => {
  try {
    const body = await request.json();
    const req = { body };
    const { taskId } = req.body;
    void taskId;
    return await route({ ...request, headers: request.headers, json: async () => body }, session);
  } catch (error) {
    if (isPlanLimitReachedError(error)) {
      const refusal = planLimitResponse(error);
      return NextResponse.json(refusal.body, { status: refusal.status });
    }
    console.error(error);
    return NextResponse.json({ message: "Internal server error", error: String(error) }, { status: 500 });
  }
};
