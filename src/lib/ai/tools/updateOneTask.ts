import { inlineAgentImagesForUser } from "@/lib/media/inlineAgentImages.server";

import { z } from "zod";
import { type ToolTaskIdentifierInput } from "@/app/api/ai/chat/stream/bulkTools";
import prisma from "@/lib/prisma";
import { toStoredHtml } from "@/utils/helperFunctions/toStoredHtml";
import generateRank from "@/utils/generateRank";
import { updateTaskSingle } from "@/utils/controllers/tasks/single";
import sendNotificationForTask from "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove";
import createArchiveActivity from "@/utils/controllers/activities/createArchiveActivity";
import { cancelDueDateJob, scheduleDueDateJob } from "@/utils/controllers/tasks/duedateQueue";
import createTaskDueDateActivity from "@/utils/controllers/activities/createTaskDueDateActivity";
import { setTaskLabels, mutateTaskLabels } from "@/lib/mcp/tasks/services";
import { taskDetailInclude } from "@/lib/mcp/tasks/mappers";
import { broadcastBoardChange, broadcastTaskChange } from "@/lib/realtime/server";
import { buildMcpTaskUrl } from "@/lib/mcp/boards/links";

import type { ProjectId, SectionId, TaskId, UserId } from "@/lib/ids";
import { ResolveTaskForToolResult, resolveTaskForTool } from "@/lib/ai/tools/execution";
import { buildActivityUser, applyPriorityUpdate, applyEstimateUpdate, sanitizeForJson, mapTaskToDetail } from "@/lib/ai/tools/helpers";

import type { ToolContext } from "./context";
import { updateTaskSchema } from "./updateTaskSchema";

type TaskWriteGuards = Pick<NonNullable<Parameters<typeof updateTaskSingle>[3]>, "expectedTitle" | "expectedDescription" | "expectedProjectId" | "expectedStatus">;

export function createTaskUpdater(context: ToolContext, input: z.infer<typeof updateTaskSchema>, expected?: TaskWriteGuards) {
  const { user, actingAgentId, body } = context;
  return async (
    identifier: ToolTaskIdentifierInput,
    taskResult?: ResolveTaskForToolResult
  ) => {
    taskResult ??= await resolveTaskForTool(user, identifier);
    if (taskResult.error) {
      return { success: false, error: taskResult.error };
    }

    const hasNonSectionUpdate =
      input.title !== undefined ||
      input.description !== undefined ||
      input.priority !== undefined ||
      input.estimate !== undefined ||
      input.due_date !== undefined ||
      input.status !== undefined ||
      input.parent_task_id !== undefined ||
      input.labels !== undefined ||
      input.add_labels !== undefined ||
      input.remove_labels !== undefined;
    const hasUpdate = hasNonSectionUpdate || input.section !== undefined;
    if (!hasUpdate) {
      return { success: false, error: "Provide at least one field to update" };
    }

    const task = taskResult.task;
    if (!task) {
      return { success: false, error: "Task not found or access denied" };
    }

    const provisional = expected ? undefined : context.provisionalTickets?.get(task.id);
    const guards: TaskWriteGuards | undefined = expected ?? (provisional
      ? { expectedTitle: provisional.title, expectedDescription: provisional.description, expectedProjectId: provisional.projectId, expectedStatus: "Normal" }
      : undefined);

    const settledValue = <T,>(result: PromiseSettledResult<T>): T => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    };
    const loadLastTaskRank = (sectionId: SectionId) =>
      prisma.task.findFirst({
        where: { sectionId, projectId: task.projectId, status: "Normal" },
        orderBy: { ranking: "desc" },
        select: { ranking: true },
      });
    const sectionWhere =
      typeof input.section === "number"
        ? { id: input.section, projectId: task.projectId, deleted: false }
        : { projectId: task.projectId, section_title: input.section, deleted: false };

    const [sectionRead, userRead, oldTaskRead, earlyLastTaskRead] = await Promise.allSettled([
      input.section !== undefined
        ? prisma.section.findFirst({
          where: sectionWhere,
          select: { id: true, section_title: true },
        })
        : Promise.resolve(null),
      prisma.user.findUnique({
        where: { id: user.id },
        select: { id: true, email: true, displayName: true, photoURL: true },
      }),
      prisma.task.findUnique({
        where: { id: task.id },
        select: { section: true, sectionId: true, status: true, dueDate: true },
      }),
      typeof input.section === "number" ? loadLastTaskRank(input.section as SectionId) : Promise.resolve(null),
    ]);

    const sectionTarget = settledValue(sectionRead);
    let sectionWarning: string | undefined;
    if (input.section !== undefined && !sectionTarget) {
      if (hasNonSectionUpdate) {
        sectionWarning = `Section "${input.section}" not found on this board -- section unchanged; other fields updated.`;
      } else {
        return {
          success: false,
          error: `Section "${input.section}" not found in this task's board. Cross-board moves aren't supported here.`,
        };
      }
    }

    const userObj = settledValue(userRead);
    const oldTask = settledValue(oldTaskRead);
    if (!userObj) return { success: false, error: "User not found" };
    if (!oldTask) return { success: false, error: "Task not found" };
    const activityUser = buildActivityUser(userObj);

    const patch: Record<string, unknown> = { id: task.id };
    if (input.title !== undefined) patch.title = input.title;
    if (input.description !== undefined)
      patch.description = await inlineAgentImagesForUser(toStoredHtml(input.description), user.id, { instructions: body?.message, inlineImages: input.inline_images, attachments: [...(input.image_urls?.map((url) => ({ url })) ?? []), ...[...(body?.images64 ?? []), ...(body?.attachments ?? [])].flatMap((file) => file.url && (input.image_urls?.includes(file.url) || input.description?.includes(file.url)) ? [{ url: file.url, fileName: file.fileName, mimeType: file.mimeType }] : [])] });
    if (input.parent_task_id !== undefined) patch.parentTaskId = input.parent_task_id;
    const dueDateValue =
      input.due_date === undefined
        ? undefined
        : input.due_date === null
          ? null
          : new Date(input.due_date);
    if (dueDateValue instanceof Date && isNaN(dueDateValue.getTime())) {
      return { success: false, error: `Invalid due_date: "${input.due_date}". Use an ISO-8601 date.` };
    }
    if (dueDateValue !== undefined) patch.dueDate = dueDateValue;
    if (input.status !== undefined) {
      patch.status = input.status;
      patch.archivedAt = input.status === "Archive" ? new Date() : null;
    }
    if (sectionTarget) {
      const lastTask = typeof input.section === "number"
        ? settledValue(earlyLastTaskRead)
        : await loadLastTaskRank(sectionTarget.id as SectionId);
      patch.sectionId = sectionTarget.id;
      patch.section = sectionTarget.section_title;
      patch.ranking = generateRank(lastTask?.ranking, undefined);
    }

    if (Object.keys(patch).length > 1) {
      const result = await updateTaskSingle(
        patch,
        activityUser,
        actingAgentId,
        {
          ...guards,
          ...(input.status === "Deleted" ? { allowTrash: true } : {}),
          ...(sectionTarget ? {
            taskMovedActivity: {
              sendNotification: () =>
                sendNotificationForTask(
                  user.id,
                  "TaskMoved",
                  task.id,
                  task.projectId,
                  actingAgentId ?? undefined,
                ),
            },
          } : {}),
        },
      );
      if (result.status !== 200) {
        return {
          success: false,
          error: provisional
            ? "The user edited this ticket while the chat was still writing it, so nothing was changed. Their edit stays. Do not retry this write; tell the user the ticket keeps their edit."
            : (result.json as { message?: string })?.message ||
              "Failed to update task",
        };
      }
    }

    if (input.status !== undefined && oldTask.status !== input.status) {
      await Promise.all([
        createArchiveActivity({
          taskId: task.id,
          fromUserId: user.id,
          fromUserDisplayName: userObj.displayName ?? "",
          fromUser: activityUser,
          newStatus: input.status,
        }),
        input.status === "Archive" ? cancelDueDateJob(task.id, task.projectId) : undefined,
        sendNotificationForTask(user.id, "TaskArchived", task.id, task.projectId, undefined),
      ]);
    }

    if (dueDateValue !== undefined) {
      const dueDateChanged =
        (oldTask.dueDate?.getTime() ?? null) !== (dueDateValue?.getTime() ?? null);
      if (dueDateChanged) {
        await Promise.all([
          createTaskDueDateActivity({
            userObj: activityUser,
            taskId: task.id,
            toDueDate: dueDateValue ?? undefined,
            fromDueDate: oldTask.dueDate ?? undefined,
          }),
          cancelDueDateJob(task.id, task.projectId).then(() =>
            dueDateValue
              ? scheduleDueDateJob({ taskId: task.id, projectId: task.projectId }, dueDateValue)
              : undefined
          ),
          sendNotificationForTask(user.id, "TaskDueDate", task.id, task.projectId, undefined),
        ]);
      }
    }

    if (input.priority !== undefined) {
      const priorityResult = await applyPriorityUpdate(
        task.id as TaskId,
        input.priority,
        user.id as UserId,
        activityUser,
        { onlyIfUnchangedDefault: guards !== undefined },
      );
      if (priorityResult.error) {
        return { success: false, error: priorityResult.error };
      }
    }

    if (input.estimate !== undefined) {
      const estimateResult = await applyEstimateUpdate(
        task.id as TaskId,
        input.estimate,
        user.id as UserId,
        activityUser,
        { onlyIfUnchangedDefault: guards !== undefined },
      );
      if (estimateResult.error) {
        return { success: false, error: estimateResult.error };
      }
    }

    const labelActor = {
      id: userObj.id,
      email: userObj.email ?? "",
      displayName: userObj.displayName,
      photoURL: userObj.photoURL,
    };
    if (input.labels !== undefined) {
      await setTaskLabels(task.id as TaskId, task.projectId as ProjectId, input.labels, labelActor);
    }
    if (input.add_labels !== undefined || input.remove_labels !== undefined) {
      await mutateTaskLabels(
        task.id as TaskId,
        task.projectId as ProjectId,
        { add: input.add_labels, remove: input.remove_labels, ...(guards ? { onlyIfUnedited: true } : {}) },
        labelActor
      );
    }

    const finalTask = await prisma.task.findUnique({
      where: { id: task.id },
      relationLoadStrategy: "join",
      include: taskDetailInclude(user.id as UserId),
    });
    if (!finalTask) {
      return { success: false, error: "Task updated but could not be retrieved" };
    }

    void broadcastBoardChange(finalTask.projectId as ProjectId, { originUserId: user.id as UserId });
    void broadcastTaskChange(finalTask.id as TaskId, { originUserId: user.id as UserId });

    if (context.provisionalTickets?.has(task.id)) {
      context.provisionalTickets.set(task.id, {
        title: finalTask.title,
        description: finalTask.description_?.content ?? "",
        projectId: finalTask.projectId as ProjectId,
      });
    }

    return sanitizeForJson({
      success: true,
      task: mapTaskToDetail(finalTask, user.id as UserId),
      url: buildMcpTaskUrl(finalTask.projectId, finalTask.uniqueIndex),
      ...(sectionWarning ? { warning: sectionWarning } : {}),
    });
  };
}
