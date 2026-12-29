import { NextResponse } from "next/server";
import { z } from "zod";
import { projectIdSchema, taskIdSchema } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import invokeDueDate from "@/utils/controllers/tasks/invokeDueDate";

const jobSchema = z.object({ taskId: taskIdSchema, projectId: projectIdSchema });

export const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    if (!job.success) throw job.error;
    return NextResponse.json({ ok: true, result: await invokeDueDate(job.data) });
  } catch (error) {
    console.error("[queues/duedateQueue] job failed", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
});

export { POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
