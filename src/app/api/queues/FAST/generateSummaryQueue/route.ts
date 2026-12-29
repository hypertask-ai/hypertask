import { z } from "zod";
import { taskIdSchema, type AgentId } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import {
  generateAndStoreTaskSummary,
  SummaryRetryableError,
} from "@/app/api/ai/_lib/taskSummaries";

export const runtime = "nodejs";

const jobSchema = z.object({ taskId: taskIdSchema, agentId: z.string().nullish() }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const parsed = jobSchema.safeParse(await request.json());
    console.log("🤔 ~ executing job:", parsed.data);
    if (!parsed.success) {
      console.error("[queues/FAST/generateSummaryQueue] invalid job", parsed.error.issues);
      return Response.json({ ok: false });
    }
    const job = parsed.data;

    const result = await generateAndStoreTaskSummary(job.taskId, {
      agentId: job.agentId as AgentId | null | undefined,
    });
    if (!result) {
      console.log("generateAndStoreTaskSummary returned empty");
      return Response.json({ skipped: true });
    }
    return Response.json({ ok: true });
  } catch (error) {
    console.log("🤔 api/queues/FAST/generateSummaryQueue ~ error:", error);
    if (error instanceof SummaryRetryableError) {
      return Response.json({ ok: false, retry: true }, { status: 503 });
    }
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
