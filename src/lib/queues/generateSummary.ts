import type { Agent, Task } from "@prisma/client";
import { scheduleJobById } from "@/lib/qstash";
import { markTaskSummaryStale, resolveTaskSummaryOwner, taskSummaryOnViewEnabled } from "@/app/api/ai/_lib/taskSummaryFreshness";
import type { TaskId } from "@/lib/ids";

export interface IReq {
  taskId: Task["id"];
  agentId?: Agent["id"] | null;
  ownerUserId?: number | null;
  activityOnlyOwnerId?: number | null;
}

export interface IJobPayload {
  runAt: Date;
  body: IReq;
}

const QUEUE_PATH = "/api/queues/FAST/generateSummaryQueue";

function buildJobId(taskId: Task["id"]) {
  return "ai-summary-for-taskId:" + taskId;
}

export default async function scheduleTaskSummaryGeneration(req: IReq) {
  const { taskId, agentId } = req;
  const summaryOnView = await taskSummaryOnViewEnabled(await resolveTaskSummaryOwner(taskId as TaskId));
  if (summaryOnView && (await markTaskSummaryStale(taskId as TaskId))) return;
  if (!(typeof agentId === "string" && agentId.length > 0)) {
    if (req.activityOnlyOwnerId) {
      return;
    }
    const runAt = new Date(new Date().getTime() + 5 * 60000);

    const res = await scheduleJobById({
      jobId: buildJobId(taskId),
      path: QUEUE_PATH,
      body: agentId === undefined ? { taskId } : { taskId, agentId },
      notBefore: Math.floor(runAt.getTime() / 1000),
    });

    return res;
  }
  return undefined;
}
