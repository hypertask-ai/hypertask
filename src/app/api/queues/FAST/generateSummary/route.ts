import { NextResponse } from "next/server";
import { z } from "zod";
import { taskIdSchema } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import scheduleTaskSummaryGeneration from "@/utils/controllers/queues/generateSummary";

export const runtime = "nodejs";

const jobSchema = z.object({
  taskId: taskIdSchema,
  agentId: z.string().nullish(),
  ownerUserId: z.number().int().nullish(),
  activityOnlyOwnerId: z.number().int().nullish(),
});

export const POST = withQstashSignatureAppRouter(async (request) => {
  const job = jobSchema.safeParse(await request.json());
  if (!job.success) return NextResponse.json({ ok: false }, { status: 400 });
  await scheduleTaskSummaryGeneration(job.data);
  return NextResponse.json({ ok: true });
});
