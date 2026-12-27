import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { teamIdSchema } from "@/lib/ids";
import { upsertTasksByTeamIdHandler } from "@/lib/queues/upsertTasksByTeamIdHandler";

export const runtime = "nodejs";

const bodySchema = z.object({ teamId: teamIdSchema.optional() }).passthrough();

const route = async (): Promise<TaskWriteRoute> => async (request) => {
  const body = bodySchema.safeParse(await request.json());
  await upsertTasksByTeamIdHandler(body.data?.teamId);
  return Response.json({ message: "Successfully upserted all tasks." });
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: route, HEAD: route, POST: route, PUT: route, PATCH: route, DELETE: route, OPTIONS: route,
}, { authenticate: async () => null });
