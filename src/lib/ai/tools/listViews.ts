import type { ProjectId, UserId } from "@/lib/ids";
import { projectVisibleViewRelations } from "@/utils/helperFunctions/Views/BoardFilterSanitizer";
import { tool } from "ai";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { sortOrderSchema } from "@/lib/ai/chatStream/request";
import { withToolErrors } from "@/lib/ai/tools/execution";
import { assertAccessibleProject, sanitizeForJson, mapViewToResponse } from "@/lib/ai/tools/helpers";

import type { ToolContext } from "./context";

export function createListViewsTool(context: ToolContext) {
  const { sendStatus, user } = context;
  return {
    hypertask_list_views: tool({
      description:
        "List accessible board views, list views for one project, or get one view by id. Returns each view's id, slug, title, and shareable url.",
      inputSchema: z.object({
        view_id: z.string().optional(),
        project_id: z.coerce.number().int().positive().optional(),
        visibility: z.enum(["Public", "Private"]).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
        sort_by: z.enum(["title", "createdAt", "lastUsedAt"]).default("lastUsedAt"),
        sort_order: sortOrderSchema.default("desc"),
      }),
      execute: withToolErrors(async (input) => {
        sendStatus("hypertask_list_views");

        const viewSelect = {
          id: true,
          userId: true,
          project_view_id: true,
          title: true,
          slug: true,
          visibility: true,
          board_sorting_stack: true,
          createdAt: true,
          lastUsedAt: true,
          owner: { select: { id: true, email: true, displayName: true } },
          ViewLastUsed: {
            where: { userId: user.id },
            select: { lastUsedAt: true },
            take: 1,
          },
        } as const;

        if (input.view_id) {
          const view = await prisma.view.findFirst({
            relationLoadStrategy: "join",
            where: { id: input.view_id },
            select: {
              ...viewSelect,
              slug: true,
              board_sorting_mode: true,
              board_sorting_order: true,
              board_filters: true,
              board_columns_view: true,
              board_subtask_setting: true,
              board_empty_sections: true,
              project_view_id: true,
              project_view: {
                select: {
                  default_view_id: true,
                  project: { select: { id: true, name: true, title: true } },
                },
              },
            },
          });

          if (!view) {
            return { success: false, error: "View does not exist" };
          }

          const hasAccess = await assertAccessibleProject(
            user.id as UserId,
            view.project_view.project.id as ProjectId
          );
          if (!hasAccess) {
            return {
              success: false,
              error: "User does not have access to project this view belongs to",
            };
          }

          if (view.owner.id !== user.id && view.visibility === "Private") {
            return {
              success: false,
              error: "Cannot access another user's private view",
            };
          }

          return sanitizeForJson({
            success: true,
            view: mapViewToResponse(view, view.project_view, true),
          });
        }

        const orderBy: Prisma.ViewOrderByWithRelationInput =
          input.sort_by === "title"
            ? { title: input.sort_order }
            : input.sort_by === "createdAt"
              ? { createdAt: input.sort_order }
              : { lastUsedAt: input.sort_order };

        if (input.project_id) {
          const access = await validateProjectAccess(input.project_id as ProjectId, user.id as UserId);
          if (access.error) {
            return { success: false, error: access.error.message };
          }

          const viewWhere: Prisma.ViewWhereInput = {
            project_view: { projectId: input.project_id },
            OR: [
              { visibility: "Public" },
              { visibility: "Private", userId: user.id },
            ],
            ...(input.visibility ? { visibility: input.visibility } : {}),
          };

          const [total, views] = await Promise.all([
            prisma.view.count({ where: viewWhere }),
            prisma.view.findMany({
              relationLoadStrategy: "join",
              where: viewWhere,
              select: {
                ...viewSelect,
                project_view: {
                  select: {
                    default_view_id: true,
                    project: { select: { id: true, name: true, title: true } },
                  },
                },
              },
              orderBy,
              take: input.limit,
              skip: input.offset,
            }),
          ]);

          return sanitizeForJson({
            success: true,
            views: views.map((view) => mapViewToResponse(view, view.project_view)),
            total,
            limit: input.limit,
            offset: input.offset,
          });
        }

        const userProjects = await prisma.project.findMany({
          where: { status: "Normal", ...getProjectWhere(user.id) },
          select: { id: true },
        });
        const projectIds = userProjects.map((project) => project.id);

        if (projectIds.length === 0) {
          return sanitizeForJson({
            success: true,
            views: [],
            total: 0,
            limit: input.limit,
            offset: input.offset,
          });
        }

        const allProjectViews = await prisma.project_View.findMany({
          relationLoadStrategy: "join",
          where: { projectId: { in: projectIds } },
          select: {
            id: true,
            default_view_id: true,
            default_view: { select: viewSelect },
            user_project_views: {
              where: { userId: user.id },
              select: { appliedView: { select: viewSelect } },
              take: 1,
            },
            project: { select: { id: true, name: true, title: true } },
          },
        });

        const allResolved = allProjectViews.flatMap((raw) => {
          const projectView = projectVisibleViewRelations(raw, user.id);
          const appliedView =
            projectView.user_project_views[0]?.appliedView ?? null;
          const defaultView = projectView.default_view;
          let view = appliedView ?? defaultView;

          if (input.visibility && view?.visibility !== input.visibility) {
            view =
              defaultView?.visibility === input.visibility ? defaultView : null;
          }

          if (!view) return [];
          return [
            mapViewToResponse(view, {
              default_view_id: projectView.default_view_id,
              project: projectView.project,
            }),
          ];
        });

        const views = allResolved.slice(input.offset, input.offset + input.limit);

        return sanitizeForJson({
          success: true,
          views,
          total: allResolved.length,
          limit: input.limit,
          offset: input.offset,
        });
      }),
    }),
  };
}
