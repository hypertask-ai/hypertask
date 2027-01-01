import type { ProjectId, UserId } from "@/lib/ids";
import { z } from "zod";
import { taskWriteRoute } from "@/lib/api/task-writes/route";
import { viewWriteJson } from "./response";
import { loadSessionUserRecord } from "@/lib/auth/sessionUserRecord";
import prisma from "@/lib/prisma";
import { broadcastBoardChange } from "@/lib/realtime/server";
import {
  isBoardEmptySectionSetting,
  PERSONAL_EMPTY_SECTIONS_UPDATE_MODE,
  TABLE_SETTINGS_UPDATE_MODE,
} from "@/models/Views/model";
import getProjectView from "@/utils/controllers/projects/views/viewsHelperAPIfunctions";
import { sanitizeBoardFilters } from "@/utils/helperFunctions/Views/BoardFilterSanitizer";
import { sanitizeTableGrouping } from "@/lib/table-view/tableGroupByTag";
import { tableViewChangedJson, tableViewSettingsForWrite, toJsonField } from "./gate-table-view-settings";
import { tableSettingsTargetIds } from "@/lib/table-view/tableViewSettings";
import { viewColumnsToWrite } from "@/utils/controllers/section/viewColumnVisibility";
import { ISection } from "@/models/model";
import {
  sanitizeBoardLayout,
} from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import {
  assertViewIsNotManagedSmartSplit,
  ManagedSmartSplitMutationError,
  MissingBoardFilterLabelError,
  withBoardFilterWriteLock,
} from "@/utils/controllers/projects/views/boardFilterWriteLock";
import { Prisma } from "@prisma/client";


const route = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Missing required information",
  allowNullBody: true,
  prepare: session => loadSessionUserRecord(session.userId as UserId),
  operation: async (body, currentUser) => {
    const req = { body };
    const userId = currentUser.id;


    const { projectId, viewId, view_settings } = req.body;
    const layoutOnly = req.body.updateMode === "layout";
    const personalEmptySectionsOnly =
      req.body.updateMode === PERSONAL_EMPTY_SECTIONS_UPDATE_MODE;
    const tableSettingsOnly = req.body.updateMode === TABLE_SETTINGS_UPDATE_MODE;
    const hasBoardLayout = Object.prototype.hasOwnProperty.call(
      view_settings ?? {},
      "board_layout"
    );

    try {
      if (!projectId)
        return viewWriteJson({ message: "Authentication required" }, 401);
      const targetView = await prisma.view.findFirst({
        where: {
          id: viewId,
          project_view: {
            projectId,
            project: {
              OR: [
                { ownerId: userId },
                {
                  members: {
                    some: { userId: currentUser.id, agentId: null, status: "Accepted" },
                  },
                },
              ],
            },
          },
          OR: [{ visibility: "Public" }, { userId: userId }],
        },
        select: { id: true },
      });
      if (!targetView) {
        return viewWriteJson({ message: "View not found on this board" }, 404);
      }
      if (personalEmptySectionsOnly) {
        const boardEmptySections = view_settings?.board_empty_sections;
        if (!isBoardEmptySectionSetting(boardEmptySections)) {
          return viewWriteJson({ message: "Invalid empty column visibility" }, 400);
        }
        await prisma.view_Last_Used.upsert({
          create: {
            userId: userId,
            viewId,
            board_empty_sections: boardEmptySections,
          },
          update: {
            board_empty_sections: boardEmptySections,
          },
          where: {
            user_view_last_used: {
              userId: userId,
              viewId,
            },
          },
          select: { id: true },
        });
        return viewWriteJson({
          viewId,
          board_empty_sections: boardEmptySections,
        }, 200);
      }
      if (tableSettingsOnly) {
        const tableSettings = tableViewSettingsForWrite(
          (view_settings ?? {}) as Record<string, unknown>,
          null,
        );
        if (!tableSettings.persistStack && !tableSettings.persistColumns) {
          return viewWriteJson({ message: "Table settings are unavailable" }, 400);
        }
        const state = await prisma.user_Project_View.findFirst({
          relationLoadStrategy: "join",
          where: { userId, project_view: { projectId } },
          select: {
            appliedViewId: true,
            unsavedViewId: true,
            project_view: { select: { default_view_id: true } },
          },
        });
        const ids = tableSettingsTargetIds({
          viewId,
          appliedViewId: state?.appliedViewId ?? null,
          defaultViewId: state?.project_view.default_view_id ?? null,
          unsavedViewId: state?.unsavedViewId ?? null,
        });
        const data = {
          ...(tableSettings.persistStack ? {
            table_sort_column: tableSettings.table_sort_column,
            table_sort_direction: tableSettings.table_sort_direction,
            table_sort_stack: toJsonField(tableSettings.table_sort_stack),
          } : {}),
          ...(tableSettings.persistColumns ? {
            table_columns: toJsonField(tableSettings.table_columns),
          } : {}),
        };
        await prisma.view.updateMany({
          where: { id: { in: ids }, project_view: { projectId } },
          data,
        });
        broadcastBoardChange(projectId, { originUserId: userId as UserId });
        return viewWriteJson(await getProjectView(projectId, userId), 200);
      }
      const mutateView = <T>(
        boardFilters: unknown,
        operation: (tx: Prisma.TransactionClient) => Promise<T>,
      ) => withBoardFilterWriteLock(
        projectId,
        boardFilters,
        async (tx) => {
          await assertViewIsNotManagedSmartSplit(tx, projectId, viewId);
          return operation(tx);
        },
      );
      if (layoutOnly) {
        const requestedLayout = view_settings?.board_layout;
        const boardLayout = sanitizeBoardLayout(requestedLayout);
        if (requestedLayout !== null && boardLayout === null) {
          return viewWriteJson({ message: "Invalid board layout" }, 400);
        }
        await mutateView(undefined, async (tx) => {
          await tx.view.update({
            where: { id: viewId },
            data: { board_layout: boardLayout, lastUsedAt: new Date() },
            select: { id: true },
          });
        });
        broadcastBoardChange(projectId, { originUserId: userId as UserId });
        return viewWriteJson({ viewId, board_layout: boardLayout }, 200);
      }
      const projectView = await prisma.project_View.upsert({
        create: {
          projectId,
        },
        update: {
        },
        where: {
          projectId,
        },
      });

      const currentDate = new Date();
      const tableSettings = tableViewSettingsForWrite(
        view_settings as Record<string, unknown>,
        null,
      );
      let sanitizedTableGroupBy =
        Object.prototype.hasOwnProperty.call(view_settings ?? {}, "table_group_by")
          ? sanitizeTableGrouping(view_settings.table_group_by)
          : undefined;
      const sanitizedBoardFilters = sanitizeBoardFilters(view_settings.board_filters);
      const columnsToWrite = viewColumnsToWrite<ISection>(
        view_settings.board_columns_view
      );
      const updatedView = await mutateView(
        sanitizedBoardFilters,
        async (tx) => {
          return tx.view.update({
            relationLoadStrategy: "join",
            where: {
              id: viewId,
            },
            include: {
              project_view: { select: { projectId: true } },
            },
            data: {
              ...(columnsToWrite
                ? {
                    board_columns_view:
                      columnsToWrite as unknown as Prisma.InputJsonValue,
                  }
                : {}),
              board_filters: sanitizedBoardFilters,
              board_sorting_mode: view_settings.board_sorting_mode,
              board_sorting_order: view_settings.board_sorting_order,
              ...(view_settings.board_sorting_stack === undefined
                ? {}
                : { board_sorting_stack: view_settings.board_sorting_stack ?? [] }),
              board_subtask_setting: view_settings.board_subtask_setting,
              board_empty_sections: view_settings.board_empty_sections,
              board_staleness: view_settings.board_staleness ?? null,
              ...(view_settings.board_show_archived === undefined
                ? {}
                : { board_show_archived: view_settings.board_show_archived ?? null }),
              table_sort_column: tableSettings.table_sort_column,
              table_sort_direction: tableSettings.table_sort_direction,
              ...tableViewChangedJson(tableSettings),
              ...(sanitizedTableGroupBy === undefined
                ? {}
                : { table_group_by: sanitizedTableGroupBy }),
              ...(hasBoardLayout
                ? { board_layout: sanitizeBoardLayout(view_settings.board_layout) }
                : {}),
              lastUsedAt: currentDate,
            },
          });
        }
      );

      const lastUsedWrite = prisma.view_Last_Used.upsert({
        create: {
          userId: updatedView.userId,
          viewId: viewId,
          lastUsedAt: currentDate,
        },
        update: {
          lastUsedAt: currentDate,
        },
        where: {
          user_view_last_used: {
            userId: updatedView.userId,
            viewId: viewId,
          },
        },
        select: { id: true },
      });

      const userProjectViewWrite = prisma.user_Project_View.upsert({
        create: {
          userId: userId,
          project_view_id: projectView.id,
          appliedViewId: updatedView.id,
        },
        update: {},
        where: {
          user_project: {
            userId: userId,
            project_view_id: projectView.id,
          },
        },
        select: { unsavedViewId: true },
      });
      const [, updatedUserProjectView] = await Promise.all([lastUsedWrite, userProjectViewWrite]);
      if (updatedUserProjectView.unsavedViewId)
        await prisma.view.delete({
          where: {
            id: updatedUserProjectView.unsavedViewId,
          },
        });
      console.log(
        "🚀 ~ consthandler:NextApiHandler= ~ updatedView:",
        updatedView
      );
      const viewProjectId = updatedView.project_view.projectId;
      const project_view_updated = await getProjectView(
        viewProjectId,
        userId
      );
      console.log(
        "🚀 ~ consthandler:NextApiHandler= ~ project_view_updated:",
        project_view_updated
      );
      broadcastBoardChange(viewProjectId as ProjectId, { originUserId: userId as UserId });

      return viewWriteJson(project_view_updated, 200);
    } catch (error) {
      console.log("🚀 ~ consthandler:NextApiHandler= ~ error:", error);
      if (
        error instanceof MissingBoardFilterLabelError ||
        error instanceof ManagedSmartSplitMutationError
      ) {
        return viewWriteJson({ message: error.message }, error.status);
      }
      return viewWriteJson(error, 500);
    }

  },
});

export const POST = route;
