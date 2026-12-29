import type { TaskId } from "@/lib/ids";
import { z } from "zod";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import {
  generateAndStoreTaskSummary,
  SummaryRetryableError,
} from "@/app/api/ai/_lib/taskSummaries"
import { commentIdsKey } from "@/utils/controllers/queues/newTaskActivityReminder"
import { getRedis } from "@/lib/redis";

export const runtime = "nodejs";

const jobSchema = z.object({ taskId: z.number(), listOfCommentsToUpsertById: z.array(z.unknown()).nullish() });

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const parsed = jobSchema.safeParse(await request.json());
    if (!parsed.success) throw parsed.error;
    const job = parsed.data;
    console.log("🚀 ~ executing job:", job)

    const result = await generateAndStoreTaskSummary(job.taskId as TaskId);
    if (!result) {
      console.log("generateAndStoreTaskSummary returned empty");
      return Response.json({ skipped: true });
    }

    if (job.listOfCommentsToUpsertById?.length) {
      try {
        const redis = await getRedis();
        await redis.srem(
          commentIdsKey(job.taskId),
          ...job.listOfCommentsToUpsertById.map(String)
        );
      } catch (e) {
        console.log("🚀 ~ NewTaskActivityQueue ~ srem commentIds error:", e);
      }
    }

    return Response.json({ ok: true });
  } catch (error) {
    console.log("🚀 ~ error:", error)
    if (error instanceof SummaryRetryableError) {
      return Response.json({ ok: false, retry: true }, { status: 503 });
    }
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
