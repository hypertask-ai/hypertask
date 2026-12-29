import type { UserId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";
import { taskWriteRoute, type TaskWriteRequest, type TaskWriteRoute } from "./route";
import { taskReadQuery } from "./read-query";
import tasksGetTask from "@/utils/controllers/tasks/getTask";
import { findTaskByTicketNumber } from "@/utils/controllers/taskDetail/load";
import { httpStatusConfig } from "@/lib/configs/http-status.config";
import { loadSessionUserRecord } from "@/lib/auth/sessionUserRecord";
import { recordHumanBoardActivity } from "@/lib/ai/humanBoardActivity";

const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie" };

const route = taskWriteRoute({
  schema: z.custom<NonNullable<TaskWriteRequest["query"]>>(() => true),
  validationMessage: "Missing required field",
  allowNullBody: true,
  prepare: async (session) => ({ userObj: await loadSessionUserRecord(session.userId as UserId), session }),
  operation: async (query, { userObj, session }) => {
    try {
      const { project, uniqueIndex } = query;
      const ticketKey = (query.ticketNumber ?? query.ticket_number) as string | undefined;
      if (ticketKey && !project && !uniqueIndex) {
        const resolved = await findTaskByTicketNumber(ticketKey, userObj.id);
        if (!resolved) return NextResponse.json(null, { status: 404, headers: privateHeaders });
        const response = await tasksGetTask(`project-${resolved.projectId}`, resolved.uniqueIndex, userObj);
        if (response.status === 200) void recordHumanBoardActivity(resolved.projectId, session);
        return NextResponse.json(response.json, { status: response.status, headers: privateHeaders });
      }
      if (!uniqueIndex || !project) {
        return NextResponse.json({ message: httpStatusConfig.statusCodes[400].userMessage }, { status: 400, headers: privateHeaders });
      }
      const response = await tasksGetTask(
        project as string,
        uniqueIndex as string,
        userObj
      );
      if (response.status === 200) void recordHumanBoardActivity((response.json as { projectId?: unknown } | null)?.projectId, session);

      return NextResponse.json(response.json, { status: response.status, headers: privateHeaders });
    } catch (error) {
      console.log({ error });
      return NextResponse.json({ message: httpStatusConfig.statusCodes[500].userMessage }, { status: 500, headers: privateHeaders });
    }
  },
});

export const GET: TaskWriteRoute = async (request, session) => {
  const response = await route({ headers: request.headers, json: async () => taskReadQuery(request) }, session);
  if (response) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Vary", "Cookie");
  }
  return response;
};
