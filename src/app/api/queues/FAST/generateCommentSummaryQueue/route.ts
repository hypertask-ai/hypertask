import { z } from "zod";
import { generateAndStoreCommentSummary } from "@/app/api/ai/_lib/commentSummaries";
import { commentIdSchema } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";

export const runtime = "nodejs";

const jobSchema = z.object({ commentId: commentIdSchema }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    console.log("🤔 ~ executing job:", job.data);
    if (!job.success) {
      console.error("[queues/FAST/generateCommentSummaryQueue] invalid job", job.error.issues);
      return Response.json({ skipped: true });
    }

    const result = await generateAndStoreCommentSummary(job.data.commentId);
    if (!result) {
      console.log("generateAndStoreCommentSummary returned empty");
      return Response.json({ skipped: true });
    }
    return Response.json({ ok: true });
  } catch (error) {
    console.log("🤔 api/queues/FAST/generateCommentSummaryQueue ~ error:", error);
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
