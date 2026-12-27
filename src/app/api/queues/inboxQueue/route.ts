import { z } from "zod";
import { taskIdSchema, userIdSchema } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import { invokeDueReminder } from "@/utils/controllers/reminders/invokeReminder";

export const runtime = "nodejs";

const jobSchema = z.object({
  id: z.number().int().positive(),
  userId: userIdSchema,
  taskId: taskIdSchema,
  remindAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
}).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    console.log("🚀 ~ job:", job.data);
    if (!job.success) {
      console.error("[queues/inboxQueue] invalid job", job.error.issues);
      return Response.json({ ok: false }, { status: 500 });
    }
    const result = await invokeDueReminder(job.data);
    return Response.json({ ok: true, result });
  } catch (error) {
    console.log("🚀 ~ error:", error);
    return Response.json({ ok: false }, { status: 500 });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };
