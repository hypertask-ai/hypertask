import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { teamIdSchema } from "@/lib/ids";
import { scheduleJobById } from "@/lib/qstash";

export const runtime = "nodejs";

const bodySchema = z.object({ teamId: teamIdSchema.optional() }).passthrough();

const route = async (): Promise<TaskWriteRoute> => async (request) => {
  const body = bodySchema.safeParse(await request.json());
  const teamId = body.data?.teamId;
  const result = await scheduleJobById({
    jobId: `initiate-ai-for-teamId: ${teamId}`,
    path: "/api/queues/Ai/upsertAllTasksByTeamIdQueue",
    body: { teamId },
    notBefore: Math.floor((Date.now() + 60000) / 1000),
  });
  return Response.json(result ?? null);
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: route, HEAD: route, POST: route, PUT: route, PATCH: route, DELETE: route, OPTIONS: route,
}, { authenticate: async () => null });
