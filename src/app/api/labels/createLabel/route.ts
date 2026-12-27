import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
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
import type { ProjectId, TaskId } from "@/lib/ids";
import type { IUser } from "@/models/model";

export const runtime = "nodejs";

const MAX_AI_PROMPT_LENGTH = 1000;

const bodySchema = z.preprocess(
  (body) => (body === null ? body : { ...Object(body) }),
  z.object({
    taskId: z.unknown().optional(),
    projectId: z.unknown().optional(),
    value: z.unknown().optional(),
    ai_prompt: z.unknown().optional(),
    CreateLabelAndReturn: z.unknown().optional(),
  }),
);
const labelIdentitySchema = z.object({ projectId: z.number(), value: z.string() });
const taskIdSchema = z.number();

const createLabel: TaskWriteRoute = async (request) => {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const body = bodySchema.parse(await request.json());
    const { ai_prompt, CreateLabelAndReturn } = body;
    const identity = body.projectId && body.value ? labelIdentitySchema.parse(body) : null;
    const [userRow, memberCheck, check] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, displayName: true },
      }),
      identity ? validateProjectMemberIds(identity.projectId, [session.userId]) : Promise.resolve(null),
      identity
        ? prisma.label.findFirst({
            where: { AND: [{ projectId: identity.projectId }, { value: identity.value }] },
          })
        : Promise.resolve(null),
    ]);
    if (!userRow) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const userObj = {
      id: userRow.id,
      displayName: userRow.displayName ?? undefined,
    } as IUser;
    if (!identity) return NextResponse.json({message:"Missing Required Information"}, { status: 400 })
    const { projectId, value } = identity;
    if (typeof ai_prompt === "string" && ai_prompt.length > MAX_AI_PROMPT_LENGTH) {
      return NextResponse.json({ message: "ai_prompt is too long" }, { status: 400 });
    }
    const aiPrompt = typeof ai_prompt === "string" && ai_prompt.trim()
      ? ai_prompt.trim()
      : null;
    if (memberCheck?.error || memberCheck?.invalidIds?.length) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
    if (check) return NextResponse.json({message:"Duplicate found"}, { status: 400 })

    if (CreateLabelAndReturn){
        const createdLabel= await prisma.label.create({
            data: { value, projectId, ai_prompt: aiPrompt },
        })
        if (aiPrompt) scheduleBackfillAiLabel(createdLabel.id, userRow.id)
        void broadcastBoardChange(projectId, { originUserId: userObj.id })
        return NextResponse.json(createdLabel)
    }
    if (body.taskId == null) {
      return NextResponse.json({ message: "taskId is required" }, { status: 400 });
    }
    const taskId = taskIdSchema.parse(body.taskId);
    const { createdLabel, taskLabels, agentWebhookDeliveryIds } =
      await prisma.$transaction(async (tx) => {
        const lockedTasks = await tx.$queryRaw<Array<{ id: TaskId | number; projectId: ProjectId | number }>>`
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
            value,
            projectId,
            ai_prompt: aiPrompt,
            task: { create: { taskId } },
          },
        });
        const labelToCheck = await tx.taskLabel.findFirst({
          where: { taskId, labelId: createdLabel.id },
          include: { label: true },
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
          actor: { userId: userObj.id, displayName: userObj.displayName },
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
    return NextResponse.json(taskLabels)
  } catch (error) {
      console.error("[labels/createLabel] request failed")
      if (error instanceof Error && error.message === "Task not found") {
        return NextResponse.json({ message: error.message }, { status: 404 });
      }
      if (error instanceof Error && error.message === "Task does not belong to the label project") {
        return NextResponse.json({ message: error.message }, { status: 400 });
      }
      return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers(
  { "*": async () => createLabel },
  { authenticate: async () => null },
);
