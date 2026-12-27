import { z } from "zod";
import { teamIdSchema } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import { upsertTasksByTeamIdHandler } from "@/lib/queues/upsertTasksByTeamIdHandler";

export const runtime = "nodejs";

const jobSchema = z.object({ teamId: teamIdSchema.optional() }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    console.log("🚀 ~ executing job:", job.data);
    await upsertTasksByTeamIdHandler(job.data?.teamId);
    return Response.json({ ok: true });
  } catch (error) {
    console.log("🚀 ~ error:", error);
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
