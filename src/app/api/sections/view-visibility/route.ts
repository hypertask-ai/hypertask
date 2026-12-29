import { getSessionUser, type SessionUser } from "@/lib/auth/getSessionUser";
import type { ProjectId, UserId } from "@/lib/ids";
import type { Section } from "@prisma/client";
import prisma from "@/lib/prisma";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { createColumnViewVisibilityHandler, type ColumnViewVisibilitySection } from "@/lib/sections/columnViewVisibilityHandler";
import { setSectionVisibilityInAllViews } from "@/utils/controllers/section/viewHelpers";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export const POST = createColumnViewVisibilityHandler({
  session: (headers) => getSessionUser(headers) as Promise<(SessionUser & { userId: UserId }) | null>,
  findSection: (userId, sectionId) =>
    prisma.section.findFirst({
      where: {
        id: sectionId,
        deleted: false,
        project: getProjectWhere(userId),
      },
      select: { id: true, projectId: true, section_title: true, ranking: true },
    }) as Promise<Pick<Section, "id" | "projectId" | "section_title" | "ranking"> | null> as Promise<ColumnViewVisibilitySection | null>,
  setVisibility: setSectionVisibilityInAllViews,
  afterChange: (projectId, userId) => {
    void broadcastBoardChange(projectId as ProjectId, { originUserId: userId as UserId });
  },
});
