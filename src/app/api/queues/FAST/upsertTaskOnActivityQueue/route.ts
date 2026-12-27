import { z } from "zod";
import { withQstashSignatureAppRouter } from "@/lib/qstash";

export const runtime = "nodejs";

const jobSchema = z.object({}).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    console.log("🤔 ~ executing job:", job.data);
    console.log("Pinecone task upsertion is retired; skipping.");
    return Response.json({ skipped: true });
  } catch (error) {
    console.log("🤔 api/queues/FAST/upsertTaskOnActivityQueue ~ error:", error);
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
