import type { TaskId, UserId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";
import { taskWriteRoute } from "./route";
import { loadSessionUserRecord } from "@/lib/auth/sessionUserRecord";
import { setTaskWaitingOn } from "@/lib/tasks/setWaitingOn";

export const POST = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Invalid request",
  allowNullBody: true,
  prepare: (session) => loadSessionUserRecord(session.userId as UserId),
  operation: async (body, currentUser) => {
    const req = { body };
    try {
      const taskId = Number(req.body.taskId) as TaskId;
      const userId = req.body.userId == null ? req.body.userId : Number(req.body.userId);
      const waitingAgentId = req.body.agentId === undefined ? undefined : req.body.agentId;
      const blockerCommentId = req.body.blockerCommentId;
      const reason = typeof req.body.reason === "string" ? req.body.reason.slice(0, 500) : undefined;
      if (!Number.isInteger(taskId) || (userId !== undefined && userId !== null && !Number.isInteger(userId))
        || (waitingAgentId !== undefined && waitingAgentId !== null && typeof waitingAgentId !== "string")
        || (blockerCommentId !== undefined && blockerCommentId !== null && (!Number.isInteger(blockerCommentId) || blockerCommentId <= 0 || blockerCommentId > 2_147_483_647))
        || (userId === undefined && blockerCommentId === undefined && waitingAgentId === undefined)) {
        return NextResponse.json({ message: "Bad request" }, { status: 400 });
      }

      const result = await setTaskWaitingOn({ taskId, userId, waitingAgentId, blockerCommentId, reason, currentUser });
      return NextResponse.json(result.body, { status: result.status });
    } catch (error) {
      console.error("/api/tasks/waiting-on", error);
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
});
