import type { Project } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { ProjectId } from "@/lib/ids";
import { taskWriteRoute, type TaskWriteRoute } from "./route";
import { taskReadQuery } from "./read-query";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import tasksGetAll from "@/utils/controllers/tasks/getAll";

const route = taskWriteRoute({
  schema: z.custom<{ projectId?: ProjectId | Project["id"] | string | string[] }>(() => true),
  validationMessage: "Missing Required Data",
  allowNullBody: true,
  operation: async (body, session, request) => {
    try {
      const { projectId } = body;
      if (!projectId) {
        return NextResponse.json("Missing Required Data", { status: 200 });
      }
      const response = taskReadQuery(request).compat === "htpr-6924"
        ? await tasksGetAll(projectId, session.userId, "compact")
        : await tasksGetAll(projectId, session.userId);
      return NextResponse.json(response.json, { status: response.status });
    } catch (error) {
      console.log(error);
      return NextResponse.json([], { status: 200 });
    }
  },
});

export const POST: TaskWriteRoute = async (request, authenticatedSession) => {
  const session = authenticatedSession ?? await getSessionUser(request.headers);
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  try {
    const body = await request.json();
    return await route({ ...request, headers: request.headers, url: request.url, json: async () => body }, session);
  } catch (error) {
    console.log(error);
    return NextResponse.json([], { status: 200 });
  }
};
