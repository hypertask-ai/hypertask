import type { ProjectId, SectionId, UserId } from "@/lib/ids";
import { tool } from "ai";
import { z } from "zod";
import { validateProjectAccess, getSectionForTask } from "@/lib/mcp/tasks/services";
import prisma from "@/lib/prisma";
import { moveTaskToDifferentBoard } from "@/utils/controllers/tasks/moveToDifferentBoard";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { taskDetailInclude } from "@/lib/mcp/tasks/mappers";
import { buildMcpTaskUrl } from "@/lib/mcp/boards/links";
import { TOOL_TASK_ID_DESCRIPTION } from "@/lib/ai/tools/constants";
import { withToolErrors, resolveTaskForTool } from "@/lib/ai/tools/execution";
import { buildActivityUser, mapTaskToDetail, sanitizeForJson } from "@/lib/ai/tools/helpers";
import { nameMovedTicketKeys } from "@/lib/mcp/tasks/previousTicketNumbers";

import type { ToolContext } from "./context";

export function createMoveTaskBetweenBoardsTool(context: ToolContext) {
  const { sendStatus, user, actingAgentId } = context;
  return {
    hypertask_move_task_between_boards: tool({
      description:
        "Move a task and its subtasks to a different project/board. Use hypertask_update_task for moving within the same board. Provide whichever task identifier you know; extra identifiers are tolerated.",
      inputSchema: z.object({
        task_id: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe(TOOL_TASK_ID_DESCRIPTION),
        ticket_number: z.string().optional(),
        unique_index: z.coerce.number().int().positive().optional(),
        project_id: z.coerce.number().int().positive().optional(),
        target_project_id: z.coerce.number().int().positive(),
        target_section_id: z.coerce.number().int().positive().optional(),
      }),
      execute: withToolErrors(async (input) => {
        sendStatus("hypertask_move_task_between_boards");
        const settledValue = <T,>(result: PromiseSettledResult<T>): T => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        };
        const [taskRead, targetAccessRead, sectionRead, userRead] = await Promise.allSettled([
          resolveTaskForTool(user, {
            task_id: input.task_id,
            ticket_number: input.ticket_number,
            unique_index: input.unique_index,
            project_id: input.project_id,
          }),
          validateProjectAccess(input.target_project_id as ProjectId, user.id as UserId),
          getSectionForTask(input.target_project_id as ProjectId, input.target_section_id as SectionId | undefined, user.id as UserId),
          prisma.user.findUnique({
            where: { id: user.id },
            select: { id: true, email: true, displayName: true, photoURL: true },
          }),
        ]);

        const taskResult = settledValue(taskRead);
        if (taskResult.error) {
          return { success: false, error: taskResult.error };
        }

        const task = taskResult.task;
        if (!task) {
          return { success: false, error: "Task not found or access denied" };
        }

        const targetAccess = settledValue(targetAccessRead);
        if (targetAccess.error) {
          return { success: false, error: targetAccess.error.message };
        }

        const sectionResult = settledValue(sectionRead);
        if (sectionResult.error) {
          return { success: false, error: sectionResult.error.message };
        }

        const userObj = settledValue(userRead);
        if (!userObj) return { success: false, error: "User not found" };
        const currentUser = buildActivityUser(userObj);

        const result = await moveTaskToDifferentBoard({
          taskId: task.id,
          targetProjectId: input.target_project_id,
          targetSectionId: sectionResult.section.id,
          currentProjectId: task.projectId,
          currentUser,
          agentId: actingAgentId,
        });

        if (!result.success) {
          return { success: false, error: result.error || "Failed to move task" };
        }

        void broadcastBoardChange(task.projectId as ProjectId, { originUserId: user.id as UserId });
        void broadcastBoardChange(input.target_project_id as ProjectId, { originUserId: user.id as UserId });

        const finalTask = await prisma.task.findUnique({
          relationLoadStrategy: "join",
          where: { id: task.id },
          include: taskDetailInclude(user.id as UserId),
        });
        if (!finalTask && !result.task) {
          return { success: false, error: "Task moved but could not be retrieved" };
        }

        const [mappedTask] = await nameMovedTicketKeys(user.id as UserId, [
          finalTask
            ? mapTaskToDetail(finalTask, user.id as UserId)
            : mapTaskToDetail(result.task, user.id as UserId),
        ]);

        return sanitizeForJson({
          success: true,
          task: mappedTask,
          url:
            mappedTask && "projectId" in mappedTask && "uniqueIndex" in mappedTask
              ? buildMcpTaskUrl(
                Number(mappedTask.projectId),
                Number(mappedTask.uniqueIndex)
              )
              : undefined,
          message: "Task moved successfully",
        });
      }),
    }),
  };
}
