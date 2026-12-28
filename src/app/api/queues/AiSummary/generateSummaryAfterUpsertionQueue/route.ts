import { z } from "zod";
import { teamIdSchema, type TaskId, type TeamId } from "@/lib/ids";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import prisma from "@/lib/prisma"
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog"
import {
  generateAndStoreTaskSummary,
  SummaryRetryableError,
} from "@/app/api/ai/_lib/taskSummaries";

export const runtime = "nodejs";

interface ITaskLocal{
    id: number;
}

type SummaryCounts = { done: number; failed: number; skipped: number };
type SummaryRun = SummaryCounts & { retry: boolean };

const jobSchema = z.object({ teamId: teamIdSchema }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    console.log("🚀 ~ executing job:", job.data);
    if (!job.success) {
      console.error("[queues/AiSummary/generateSummaryAfterUpsertionQueue] invalid job", job.error.issues);
      return Response.json({ ok: false });
    }
    const { retry, ...counts } = await generateSummariesByTeamIdHandler(job.data.teamId);
    if (retry) return Response.json({ ok: false, retry, ...counts }, { status: 503 });
    return Response.json({ ok: counts.failed === 0, ...counts });
  } catch (error) {
    console.log("🚀 ~ error:", error);
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };

async function generateSummariesByTeamIdHandler(teamId: TeamId): Promise<SummaryRun> {
    const allTasks = await prisma.task.findMany({
        where:{
            project:{teamId},
            status:{not:"Deleted"},

        },
        select:{
            id:true,
        },
        orderBy:{updatedAt:"desc"}
    })
    console.log("Summary tasks loaded", { taskCount: allTasks.length })
    const batchSize = 40;
    const run: SummaryRun = { done: 0, failed: 0, skipped: 0, retry: false };

    for (let i = 0; i < allTasks.length; i += batchSize) {
        await generateBatchSummaries(allTasks.slice(i, i + batchSize), run);
        if (i + batchSize < allTasks.length) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
    console.log("Summary tasks completed", run);
    return run;
}


async function generateBatchSummaries(tasksBatch: ITaskLocal[], run: SummaryRun) {
    await logPersonal(null, "processBatch", { count: tasksBatch.length, taskIds: tasksBatch.map((task) => task.id), }, tasksBatch)
    for (const task of tasksBatch) {
        try {
            const summary = await generateAndStoreTaskSummary(task.id as TaskId);
            if (summary) run.done += 1;
            else run.skipped += 1;
        } catch (error) {
            console.error("Task summary failed", { taskId: task.id, error });
            run.failed += 1;
            if (error instanceof SummaryRetryableError) run.retry = true;
        }
    }
}
