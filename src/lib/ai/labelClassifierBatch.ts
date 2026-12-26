import type { Project, Task, Team, User } from "@prisma/client";

import {
  buildSmartLabelBatchRequest,
  chunkForBatch,
  labelTaskContentHash,
  type SmartLabelBatchItem,
} from "@/lib/ai/batch/batchJobs";
import { submitBatch } from "@/lib/ai/batch/submitBatch";
import type { TeamId, UserId } from "@/lib/ids";

export type SmartLabelBatchTask = {
  id: Task["id"];
  projectId: Project["id"];
  title: string;
  description: string;
  updatedAt: Date;
  classificationSnapshot?: { inputHash: string; assigned: boolean };
};

export async function submitSmartLabelBatch(args: {
  label: { id: string; prompt: string };
  model: string;
  gatewayKey: string;
  teamId: Team["id"];
  usageUserId: User["id"];
  tasks: SmartLabelBatchTask[];
}): Promise<void> {
  const definitions = [{ labelId: args.label.id, prompt: args.label.prompt }];
  for (const chunk of chunkForBatch(args.tasks)) {
    await submitBatch({
      kind: "smart-label",
      teamId: args.teamId as TeamId,
      userId: args.usageUserId as UserId,
      model: args.model,
      gatewayKey: args.gatewayKey,
      requests: chunk.map((task) =>
        buildSmartLabelBatchRequest({
          id: `t${task.id}`,
          model: args.model,
          task,
          definitions,
        }),
      ),
      items: Object.fromEntries(
        chunk.map((task): [string, SmartLabelBatchItem] => [
          `t${task.id}`,
          {
            taskId: task.id,
            projectId: task.projectId,
            labelId: args.label.id,
            promptAtSubmit: args.label.prompt,
            contentHash: labelTaskContentHash(task),
            snapshotAt: task.updatedAt.toISOString(),
            classificationSnapshot: task.classificationSnapshot,
          },
        ]),
      ),
    });
  }
}
