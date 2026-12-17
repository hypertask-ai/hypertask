
import type { NextApiRequest, NextApiResponse } from 'next'
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_10381_REMINDERS_TRASH_FILTER_FLAG } from "@/lib/flags/definitions/htpr-10381-reminders-trash-filter";



export default  async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const session = await getSessionUser(
    new Headers(req.headers as Record<string, string>)
  );
  if (!session) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  try {
    const filterTrashedTasks = await isFeatureEnabled(HTPR_10381_REMINDERS_TRASH_FILTER_FLAG, session.userId);
    let taskWhere: Prisma.TaskWhereInput = { project: projectContentAccessWhere(session.userId) };
    if (filterTrashedTasks) {
      taskWhere = { status: { not: "Deleted" }, project: projectContentAccessWhere(session.userId) };
    }
    const reminders = await prisma.reminder.findMany({
        relationLoadStrategy: "join",
        where:{
            userId: session.userId,
            status:"Normal",
            task: taskWhere,
            
        },
        include:{
            task:{
                include:{
                    project:true,
                    user: { select: { id: true, displayName: true, photoURL: true, email: true } }
                }
            }
        },
        orderBy:{
            createdAt:"desc"
        },
        distinct:["taskId"]
    })
    return res.status(200).json(reminders)
  } catch (error) {
      console.error("[reminders/getAll] request failed")
      return res.status(500).json(error)
  }
}
