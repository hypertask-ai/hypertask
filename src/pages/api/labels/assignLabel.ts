
import type { NextApiRequest, NextApiResponse } from 'next'
import prisma from "@/lib/prisma";
import createLabelActivity from '@/utils/controllers/activities/createLabelActivity';
import { broadcastBoardChange, broadcastTaskChange } from '@/lib/realtime/server';
import {
  persistAgentTaskUpdatedWebhook,
  publishAgentWebhookDeliveries,
} from '@/lib/agentWebhooks/outbox';
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { validateProjectMemberIds } from "@/lib/mcp/tasks/services";
import { labelBodySchema } from "@/lib/api/contracts/taskWrites";
import type { TaskId, UserId, ProjectId } from "@/lib/ids";
import type { IUser } from "@/models/model";

class LabelAssignmentError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404,
  ) {
    super(message);
    this.name = "LabelAssignmentError";
  }
}



export default  async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
 
  try {
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userRow = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, displayName: true },
    });
    if (!userRow) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userObj = {
      id: userRow.id,
      displayName: userRow.displayName ?? undefined,
    } as IUser;
    
    const parsed = labelBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid label assignment" });
    const { taskId, labelId, intent } = parsed.data as typeof parsed.data & { taskId: TaskId };
    const { changed, projectId, taskLabels, agentWebhookDeliveryIds } =
      await prisma.$transaction(async (tx) => {
      const lockedTasks = await tx.$queryRaw<Array<{ projectId: number }>>`
          SELECT "projectId"
          FROM "Task"
          WHERE "id" = ${taskId}
          FOR UPDATE
      `;
      const task = lockedTasks[0];
      if (!task) throw new LabelAssignmentError("Task not found", 404);
      const memberCheck = await validateProjectMemberIds(task.projectId, [userObj.id]);
      if (memberCheck.error || memberCheck.invalidIds?.length) {
        throw new LabelAssignmentError("Forbidden", 403);
      }

        await tx.$queryRaw<Array<{ id: number }>>`
          SELECT "id"
          FROM "TaskLabel"
          WHERE "taskId" = ${taskId}
          FOR UPDATE
        `;

        const lockedLabels = await tx.$queryRaw<Array<{ projectId: number }>>`
          SELECT "projectId"
          FROM "Label"
          WHERE "id" = ${labelId}
          FOR UPDATE
        `;
        const label = lockedLabels[0];
        if (!label) {
          throw new LabelAssignmentError("Label not found", 404);
        }
        if (label.projectId !== task.projectId) {
          throw new LabelAssignmentError(
            "Label does not belong to the task project",
            400,
          );
        }

        const labelsBefore = await tx.taskLabel.findMany({
          where: { taskId },
          include: { label: true },
          relationLoadStrategy: "join",
        });

        const labelToCheck = labelsBefore.find((row) => row.labelId === labelId) ?? null;
        let projectId = task.projectId;
        const alreadyInIntendedState =
          (intent === "assign" && labelToCheck !== null) ||
          (intent === "remove" && labelToCheck === null);
        if (alreadyInIntendedState) {
          return { changed: false, projectId, taskLabels: labelsBefore, agentWebhookDeliveryIds: [] };
        }
        let taskLabels;

        if (!labelToCheck) {
          const labelAssigned = await tx.taskLabel.create({
            data: { labelId, taskId },
            include: { label: true },
            relationLoadStrategy: "join",
          });
          await createLabelActivity({
            userObj,
            toTaskLabel: labelAssigned,
            taskId,
            status: "Assigned",
            transaction: tx,
          });
          taskLabels = [...labelsBefore, labelAssigned];
        } else {
          await tx.taskLabel.delete({ where: { id: labelToCheck.id } });
          await createLabelActivity({
            userObj,
            toTaskLabel: labelToCheck,
            taskId,
            status: "Removed",
            transaction: tx,
          });
          taskLabels = labelsBefore.filter((row) => row !== labelToCheck);
        }
        const agentWebhookDeliveryIds = await persistAgentTaskUpdatedWebhook(tx, {
          taskId,
          actor: {
            userId: userObj.id as UserId,
            displayName: userObj.displayName,
          },
          changes: {
            labels: {
              from: labelsBefore.map(({ label }) => ({ id: label.id, value: label.value })),
              to: taskLabels.map(({ label }) => ({ id: label.id, value: label.value })),
            },
          },
        });
        return { changed: true, projectId, taskLabels, agentWebhookDeliveryIds };
      });

    if (!changed) return res.status(200).json(taskLabels);

    try {
      await publishAgentWebhookDeliveries(agentWebhookDeliveryIds);
    } catch (error) {
      console.warn("[assign-label] agent task.updated webhook publish failed; outbox sweep will retry", {
        taskId,
        error,
      });
    }
    
    void broadcastBoardChange(projectId as ProjectId, { originUserId: userObj.id as UserId })
    void broadcastTaskChange(Number(taskId) as TaskId, { originUserId: userObj.id as UserId })
    return res.status(200).json(taskLabels)

  } catch (error) {
      console.error("[labels/assignLabel] request failed")
      if (error instanceof LabelAssignmentError) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      return res.status(500).json({ message: "Internal server error" })
  }
}
