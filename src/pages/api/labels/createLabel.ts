
import type { NextApiRequest, NextApiResponse } from 'next'
import prisma from "@/lib/prisma";
import createLabelActivity from '@/utils/controllers/activities/createLabelActivity';
import { broadcastBoardChange } from '@/lib/realtime/server';
import { scheduleBackfillAiLabel } from '@/lib/ai/labelClassifier';
import { validateProjectMemberIds } from '@/lib/mcp/tasks/services';
import {
  persistAgentTaskUpdatedWebhook,
  publishAgentWebhookDeliveries,
} from '@/lib/agentWebhooks/outbox';
import { getSessionUser } from "@/lib/auth/getSessionUser";
import type { IUser } from "@/models/model";

const MAX_AI_PROMPT_LENGTH = 1000;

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
    const {taskId, projectId, value, ai_prompt, CreateLabelAndReturn} = req.body;
    const hasLabelIdentity = Boolean(projectId && value);
    const [userRow, memberCheck, check] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, displayName: true },
      }),
      hasLabelIdentity ? validateProjectMemberIds(projectId, [session.userId]) : Promise.resolve(null),
      hasLabelIdentity
        ? prisma.label.findFirst({
            where: {
              AND: [
                { projectId: projectId },
                { value: value },
              ],
            },
          })
        : Promise.resolve(null),
    ]);
    if (!userRow) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userObj = {
      id: userRow.id,
      displayName: userRow.displayName ?? undefined,
    } as IUser;
    if (!projectId || !value) return res.status(400).json({message:"Missing Required Information"})
    if (typeof ai_prompt === "string" && ai_prompt.length > MAX_AI_PROMPT_LENGTH) {
      return res.status(400).json({ message: "ai_prompt is too long" });
    }
    const aiPrompt = typeof ai_prompt === "string" && ai_prompt.trim()
      ? ai_prompt.trim()
      : null;
    if (memberCheck?.error || memberCheck?.invalidIds?.length) {
      return res.status(403).json({ message: "Forbidden" });
    }
    if (check) return res.status(400).json({message:"Duplicate found"})
    

    if (CreateLabelAndReturn){
        const createdLabel= await prisma.label.create({
            data:{
                value:value,
                projectId:projectId,
                ai_prompt: aiPrompt,
            }
        })
        if (aiPrompt) scheduleBackfillAiLabel(createdLabel.id, userRow.id)
        void broadcastBoardChange(projectId, { originUserId: userObj.id })
        return res.status(200).json(createdLabel)
    }
    if (taskId == null) {
      return res.status(400).json({ message: "taskId is required" });
    }
    const { createdLabel, taskLabels, agentWebhookDeliveryIds } =
      await prisma.$transaction(async (tx) => {
        const lockedTasks = await tx.$queryRaw<
          Array<{ id: number; projectId: number }>
        >`
          SELECT "id", "projectId"
          FROM "Task"
          WHERE "id" = ${taskId}
          FOR UPDATE
        `;
        const lockedTask = lockedTasks[0];
        if (!lockedTask) {
          throw new Error("Task not found");
        }
        if (lockedTask.projectId !== projectId) {
          throw new Error("Task does not belong to the label project");
        }

        const labelsBefore = await tx.taskLabel.findMany({
          where: { taskId },
          select: { label: { select: { id: true, value: true } } },
          relationLoadStrategy: "join",
        });
        const createdLabel = await tx.label.create({
          data: {
            value: value,
            projectId: projectId,
            ai_prompt: aiPrompt,
            task: {
              create: {
                taskId: taskId,
              },
            },
          },
        });
        const labelToCheck = await tx.taskLabel.findFirst({
          where: {
            taskId: taskId,
            labelId: createdLabel.id,
          },
          include: {
            label: true,
          },
        });
        const taskLabels = await tx.taskLabel.findMany({
          where: { taskId },
          include: { label: true },
          relationLoadStrategy: "join",
        });
        if (!labelToCheck) {
          throw new Error("Created label was not attached to the task");
        }
        await createLabelActivity({
          userObj,
          toTaskLabel: labelToCheck,
          taskId,
          status: "Created",
          transaction: tx,
        });
        const agentWebhookDeliveryIds = await persistAgentTaskUpdatedWebhook(tx, {
          taskId,
          actor: {
            userId: userObj.id,
            displayName: userObj.displayName,
          },
          changes: {
            labels: {
              from: labelsBefore.map(({ label }) => ({ id: label.id, value: label.value })),
              to: taskLabels.map(({ label }) => ({ id: label.id, value: label.value })),
            },
          },
        });
        return { createdLabel, taskLabels, agentWebhookDeliveryIds };
      });

    if (aiPrompt) scheduleBackfillAiLabel(createdLabel.id, userRow.id)

    try {
      await publishAgentWebhookDeliveries(agentWebhookDeliveryIds);
    } catch (error) {
      console.warn("[create-label] agent task.updated webhook publish failed; outbox sweep will retry", {
        taskId,
        error,
      });
    }
    
    void broadcastBoardChange(projectId, { originUserId: userObj.id })
    return res.status(200).json(taskLabels)
  } catch (error) {
      console.error("[labels/createLabel] request failed")
      if (error instanceof Error && error.message === "Task not found") {
        return res.status(404).json({ message: error.message });
      }
      if (error instanceof Error && error.message === "Task does not belong to the label project") {
        return res.status(400).json({ message: error.message });
      }
      return res.status(500).json({ message: "Internal server error" })
  }
}
