import type { UserId, TeamId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";

import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export function slackAccessibleProjectWhere(
  teamId: TeamId,
  userId: UserId,
): Prisma.ProjectWhereInput {
  return {
    AND: [{ status: "Normal", teamId }, getProjectWhere(userId)],
  };
}
