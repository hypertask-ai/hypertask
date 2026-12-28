import { z } from "zod";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import { deliverAgentWebhook } from "@/lib/agentWebhooks/delivery";

export const runtime = "nodejs";

const jobSchema = z.object({ deliveryId: z.string().trim().min(1) }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  const body = await request.json().catch((error: unknown) => {
    console.warn("[agent-webhook] Could not read the job body", error instanceof Error ? error.name : "unknown");
    return null;
  });
  const job = jobSchema.safeParse(body);
  if (!job.success) {
    return Response.json({ ok: false, error: "deliveryId is required" }, { status: 400 });
  }

  try {
    const result = await deliverAgentWebhook(job.data.deliveryId);
    return Response.json({ ok: true, result });
  } catch (error) {
    console.error("[agent-webhook] delivery queue failed", error);
    return Response.json({ ok: false }, { status: 500 });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
