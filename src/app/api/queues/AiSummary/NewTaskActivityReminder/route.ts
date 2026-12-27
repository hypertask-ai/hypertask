import { NextResponse } from "next/server";
import { z } from "zod";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import scheduleNewTaskActivityReminder from "@/utils/controllers/queues/newTaskActivityReminder";

export const runtime = "nodejs";

const jobSchema = z.object({
  taskId: z.number().int().positive(),
  listOfCommentsToUpsertById: z.array(z.number().int()),
});

export const POST = withQstashSignatureAppRouter(async (request) => {
  const job = jobSchema.safeParse(await request.json());
  if (!job.success) return NextResponse.json({ ok: false }, { status: 400 });
  await scheduleNewTaskActivityReminder(job.data);
  return NextResponse.json({ ok: true });
});
