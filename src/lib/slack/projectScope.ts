import type { UserId, TeamId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";

import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export function slackAccessibleProjectWhere(
  teamId: TeamId | string,
  userId: UserId | number,
): Prisma.ProjectWhereInput {
  return {
    AND: [{ status: "Normal", teamId }, getProjectWhere(userId)],
  };
}
