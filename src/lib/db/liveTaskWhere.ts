import type { Prisma } from "@prisma/client";
import { VISIBLE_ROW_STATUS } from "@/lib/db/softDeleteReads";

export function liveTaskWhere(): Pick<Prisma.TaskWhereInput, "status"> {
  return { status: VISIBLE_ROW_STATUS };
}
