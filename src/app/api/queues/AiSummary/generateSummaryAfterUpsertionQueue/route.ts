import { z } from "zod";
import { teamIdSchema, type TeamId } from "@/lib/ids";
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

const jobSchema = z.object({ teamId: teamIdSchema }).passthrough();

const POST = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = jobSchema.safeParse(await request.json());
    console.log("🚀 ~ executing job:", job.data);
    if (!job.success) {
      console.error("[queues/AiSummary/generateSummaryAfterUpsertionQueue] invalid job", job.error.issues);
      return Response.json({ ok: false });
    }
    const result = await generateSummariesByTeamIdHandler(job.data.teamId);
    return Response.json({ ok: result === "Success" });
  } catch (error) {
    console.log("🚀 ~ error:", error);
    if (error instanceof SummaryRetryableError) {
      return Response.json({ ok: false, retry: true }, { status: 503 });
    }
    return Response.json({ ok: false });
  }
});

export { POST, POST as GET, POST as HEAD, POST as PUT, POST as PATCH, POST as DELETE, POST as OPTIONS };

const generateSummariesByTeamIdHandler = async(teamId: TeamId)=>{

    try {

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

        for (let i = 0; i < allTasks.length; i += batchSize) {
            const tasksBatch = allTasks.slice(i, i + batchSize);
            await generateBatchSummaries(tasksBatch);
            if (i + batchSize < allTasks.length) {
                console.log(`Waiting for 100ms before processing the next batch...`);
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            console.log("tasks completed: ", i)
        }
        return "Success"
    } catch (error) {
        console.log("🚀 ~ upsertTasksByTeamIdHandler ~ error:", error)
        if (error instanceof SummaryRetryableError) throw error;
        return "Error"
    }
}


async function generateBatchSummaries(tasksBatch:ITaskLocal[]) {
    await logPersonal(null, "processBatch", { count: tasksBatch.length, taskIds: tasksBatch.map((task) => task.id), }, tasksBatch)
    try {
        for (const x of tasksBatch){
            const result = await generateAndStoreTaskSummary(x.id);
            if (!result) {
                console.log("generateAndStoreTaskSummary returned empty");
                continue;
            }
        }

        console.log("Batch operation completed.");
    } catch (error) {
        console.error("Error processing batch:", error);
        if (error instanceof SummaryRetryableError) throw error;
    }
}
