import { z } from "zod";
import { teamIdSchema } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import generateSummaryAfterUpsertionReminder from "@/lib/queues/generateSummaryAfterUpsertionReminder";

export const runtime = "nodejs";

const jobSchema = z.object({ teamId: teamIdSchema }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  const job = jobSchema.safeParse(await request.json());
  if (!job.success) return Response.json({ error: "Invalid teamId" }, { status: 400 });
  return Response.json((await generateSummaryAfterUpsertionReminder(job.data.teamId)) ?? null);
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
