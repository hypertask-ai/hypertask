import type { Task } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseProjectId, type UserId } from "@/lib/ids";
import { taskWriteRoute } from "./route";
import { updateTaskSingle } from "@/utils/controllers/tasks/single";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { loadSessionUserRecord } from "@/lib/auth/sessionUserRecord";

export const POST = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Invalid request",
  allowNullBody: true,
  prepare: (session) => loadSessionUserRecord(session.userId as UserId),
  operation: async (body, currentUser) => {
    try {
      const { orphanId, parentId } = body ?? {};

      if (!orphanId || !parentId) {
        return NextResponse.json({ message: "Missing Required Data" }, { status: 400 });
      }

      const response = await updateTaskSingle({id: orphanId, parentTaskId: parentId}, currentUser)

      if (response.status === 200) {
        const projectId = parseProjectId((response.json as Partial<Pick<Task, "projectId">> | null | undefined)?.projectId);
        void broadcastBoardChange(projectId.ok ? projectId.value : undefined, { originUserId: currentUser.id as UserId });
      }

      return NextResponse.json(response.json, { status: response.status });
    } catch (error) {
      console.error("[tasks/addParent] request failed", error);
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
});
