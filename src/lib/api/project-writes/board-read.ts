import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { taskWriteRoute, type TaskWriteRoute } from "@/lib/api/task-writes/route";
import getBoardTasks from "@/utils/controllers/projects/getBoardTasks";
import { recordHumanBoardActivity } from "@/lib/ai/humanBoardActivity";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG } from "@/lib/flags/keys";

const route = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Missing required information",
  allowNullBody: true,
  operation: async (body, session) => {
    const req = { body };
    const parallel = await isFeatureEnabled(HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG, session.userId).catch(() => false);
    const response = parallel
      ? await getBoardTasks(req.body.projectId, session.userId, session.userId, { parallel: true })
      : await getBoardTasks(req.body.projectId, session.userId, session.userId);
    if (response.status === 200) void recordHumanBoardActivity(req.body.projectId, session);
    return NextResponse.json(response.json, { status: response.status });
  },
});

export const POST: TaskWriteRoute = async (request, authenticatedSession) => {
  const session = authenticatedSession ?? await getSessionUser(request.headers);
  if (!session) return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
  return route(request, session);
};
