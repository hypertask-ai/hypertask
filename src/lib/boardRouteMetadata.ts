import { projectContentAccessWhere, savedViewBoardAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import "server-only";

import type { ProjectId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { cache } from "react";

export const getProjectForValidation = cache(async (
  userId: UserId | number,
  projectId: ProjectId | string,
  viewSlug?: string | null,
) => {
  try {
    const numericProjectId = Number(projectId);
    if (!Number.isSafeInteger(numericProjectId) || numericProjectId <= 0) {
      return { success: false as const, project: null };
    }

    const viewTitleSelect = {
      project_view: {
        select: {
          allViews: {
            where: {
              slug: viewSlug ?? "__default_board_view__",
              OR: [
                { visibility: "Public", project_view: { project: savedViewBoardAccessWhere(userId) } },
                { userId },
              ],
            },
            select: { title: true },
            take: 1,
          },
        },
      },
    } satisfies Prisma.ProjectSelect;

    const project = await prisma.project.findFirst({
      relationLoadStrategy: "join",
      where: {
        id: numericProjectId,
        ...projectContentAccessWhere(userId),
      },
      select: {
        id: true,
        title: true,
        teamId: true,
        team: {
          select: {
            id: true,
            title: true,
          },
        },
        ...(viewSlug ? viewTitleSelect : ({} as typeof viewTitleSelect)),
      },
    });

    if (!project) return { success: false as const, project: null };

    return {
      success: true as const,
      project: {
        id: project.id,
        title: project.title,
        teamId: project.teamId,
        team: project.team,
        viewTitle: viewSlug
          ? project.project_view?.allViews[0]?.title ?? null
          : null,
      },
    };
  } catch (error) {
    console.error("❌ getProjectForValidation failed:", error);
    return { success: false as const, project: null };
  }
});
