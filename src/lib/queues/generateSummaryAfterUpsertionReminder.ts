import type { Team } from "@prisma/client";
import { scheduleJobById } from "@/lib/qstash";

const QUEUE_PATH = "/api/queues/AiSummary/generateSummaryAfterUpsertionQueue";

function buildJobId(teamId: Team["id"]) {
  return "generateBatchSummaries-ai-for-teamId: " + teamId;
}

export default  async function generateSummaryAfterUpsertionReminder(
  teamId: Team["id"],
) {
    const runAt = new Date(new Date().getTime() + 2 * 60000);

    const res = await scheduleJobById({
        jobId: buildJobId(teamId),
        path: QUEUE_PATH,
        body: { teamId },
        notBefore: Math.floor(runAt.getTime() / 1000),
    });

    return res

}
