import type { AgentId, ProjectId, SectionId, UserId } from "@/lib/ids";
import { tool } from "ai";
import { z } from "zod";
import { createSection, updateSection, deleteSection } from "@/lib/mcp/sections/services";
import prisma from "@/lib/prisma";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { requireCrossMessageConfirmation } from "@/lib/ai/bulkConfirmation";
import { withToolErrors } from "@/lib/ai/tools/execution";
import { sanitizeForJson, assertAccessibleProject } from "@/lib/ai/tools/helpers";

import type { ToolContext } from "./context";

export function createSectionTool(context: ToolContext) {
  const { sendStatus, user, actingAgentId, confirmationSessionId, bulkPreviewsIssued } = context;
  return {
    hypertask_section: tool({
      description:
        "List, create, rename, or delete sections/columns for a project. Defaults to listing sections.",
      inputSchema: z.object({
        action: z.enum(["list", "create", "rename", "delete"]).default("list"),
        project_id: z.coerce.number().int().positive(),
        include_hidden: z.boolean().default(false),
        section_id: z.coerce.number().int().positive().optional(),
        title: z.string().max(200).optional(),
        after_section_id: z.coerce.number().int().positive().optional(),
        confirmed: z
          .boolean()
          .optional()
          .describe(
            "Set true only after the user explicitly confirms deleting this non-empty section and moving its tasks."
          ),
      }),
      execute: withToolErrors(async (input) => {
        const settledValue = <T,>(result: PromiseSettledResult<T>): T => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        };
        sendStatus("hypertask_section");
        if (input.action === "create") {
          const title = input.title?.trim();
          if (!title) {
            return { success: false, error: "title is required to create a section" };
          }
          const result = await createSection({
            projectId: input.project_id as ProjectId,
            title,
            userId: user.id as UserId,
            afterSectionId: input.after_section_id as SectionId | undefined,
          });
          if (!result.success) {
            return {
              success: false,
              error: result.message || result.error,
            };
          }
          const taskCount = await prisma.task.count({
            where: {
              projectId: input.project_id,
              section: result.section.section_title,
              status: "Normal",
            },
          });
          void broadcastBoardChange(input.project_id as ProjectId, { originUserId: user.id as UserId });
          return sanitizeForJson({
            success: true,
            section: { ...result.section, taskCount },
            message: "Section created successfully",
          });
        }

        if (input.action === "rename") {
          if (!input.section_id) {
            return { success: false, error: "section_id is required to rename a section" };
          }
          const title = input.title?.trim();
          if (!title) {
            return { success: false, error: "title is required to rename a section" };
          }
          const result = await updateSection({
            projectId: input.project_id as ProjectId,
            sectionId: input.section_id as SectionId,
            userId: user.id as UserId,
            title,
          });
          if (!result.success) {
            return {
              success: false,
              error: result.message || result.error,
            };
          }
          const taskCount = await prisma.task.count({
            where: {
              projectId: input.project_id,
              section: result.section.section_title,
              status: "Normal",
            },
          });
          void broadcastBoardChange(input.project_id as ProjectId, { originUserId: user.id as UserId });
          return sanitizeForJson({
            success: true,
            section: { ...result.section, taskCount },
            message: "Section updated successfully",
          });
        }

        if (input.action === "delete") {
          if (!input.section_id) {
            return { success: false, error: "section_id is required to delete a section" };
          }
          const sectionPromise = prisma.section.findFirst({
            where: {
              id: input.section_id,
              projectId: input.project_id,
              deleted: false,
            },
            select: { id: true, section_title: true },
          });
          const taskGroupsPromise = prisma.task.groupBy({
            by: ["sectionId", "section"],
            where: { projectId: input.project_id, status: "Normal" },
            _count: { _all: true },
          });
          const [accessRead, sectionRead, taskGroupsRead] = await Promise.allSettled([
            assertAccessibleProject(user.id as UserId, input.project_id as ProjectId),
            sectionPromise,
            taskGroupsPromise,
          ]);
          const hasAccess = settledValue(accessRead);
          if (!hasAccess) {
            return { success: false, error: "Project not found or access denied" };
          }
          const section = settledValue(sectionRead);
          const taskGroups = settledValue(taskGroupsRead);
          if (!section) {
            return { success: false, error: "Section not found or access denied" };
          }
          const taskCount = taskGroups
            .filter((group) => group.sectionId === section.id || group.section === section.section_title)
            .reduce((total, group) => total + group._count._all, 0);
          if (taskCount > 0) {
            const operationKey = `delete-section:${input.project_id}:${section.id}`;
            const destination = await prisma.section.findFirst({
              where: {
                projectId: input.project_id,
                deleted: false,
                id: { not: section.id },
              },
              select: { id: true, section_title: true },
              orderBy: { ranking: "asc" },
            });
            if (!destination) {
              return {
                success: false,
                error:
                  "Cannot delete the only section while it still contains tasks.",
              };
            }
            if (
              await requireCrossMessageConfirmation({
                userId: user.id as UserId,
                sessionId: confirmationSessionId,
                operationKey,
                confirmed: input.confirmed,
                previewsIssuedThisRequest: bulkPreviewsIssued,
              }) === "preview"
            ) {
              return sanitizeForJson({
                success: false,
                confirmation_required: true,
                section,
                task_count: taskCount,
                destination_section: destination,
                message:
                  `Deleting this section would move ${taskCount} tasks` +
                  ` to "${destination.section_title}".` +
                  " Nothing has been changed yet. Ask the user to confirm, then call this tool in a new message with confirmed: true.",
              });
            }
          }
          const result = await deleteSection({
            projectId: input.project_id as ProjectId,
            sectionId: input.section_id as SectionId,
            userId: user.id as UserId,
          }, actingAgentId as AgentId | null | undefined);
          if (!result.success) {
            return {
              success: false,
              error: result.message || result.error,
            };
          }
          void broadcastBoardChange(input.project_id as ProjectId, { originUserId: user.id as UserId });
          return sanitizeForJson({
            success: true,
            message: result.message,
            moved_task_count: result.movedTaskCount,
            destination_section: result.destinationSection,
          });
        }

        const sectionsPromise = prisma.section.findMany({
          where: {
            projectId: input.project_id,
            deleted: false,
            ...(input.include_hidden ? {} : { visibility: true }),
          },
          select: {
            id: true,
            section_title: true,
            projectId: true,
            visibility: true,
            deleted: true,
            ranking: true,
          },
          orderBy: { ranking: "asc" },
        });
        const taskCountRowsPromise = prisma.task.groupBy({
          by: ["section"],
          where: { projectId: input.project_id, status: "Normal" },
          _count: { _all: true },
        });
        const [accessRead, sectionsRead, taskCountRowsRead] = await Promise.allSettled([
          assertAccessibleProject(user.id as UserId, input.project_id as ProjectId),
          sectionsPromise,
          taskCountRowsPromise,
        ]);
        const hasAccess = settledValue(accessRead);
        if (!hasAccess) {
          return { success: false, error: "Project not found or access denied" };
        }
        const sections = settledValue(sectionsRead);
        const taskCountRows = settledValue(taskCountRowsRead);
        const taskCountBySection = new Map<string, number>(
          taskCountRows.map((row) => [row.section, row._count._all]),
        );
        const sectionList = sections.map((section) => ({
          id: section.id,
          section_title: section.section_title,
          projectId: section.projectId,
          visibility: section.visibility,
          deleted: section.deleted,
          ranking: section.ranking,
          taskCount: taskCountBySection.get(section.section_title) ?? 0,
        }));

        return sanitizeForJson({
          success: true,
          sections: sectionList,
          projectId: input.project_id,
        });
      }),
    }),
  };
}
