
import prisma from '@/lib/prisma'
import type { NextApiRequest, NextApiResponse } from 'next'
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

function parseTimestamp(value: unknown): Date | null {
  if (typeof value !== "number" && typeof value !== "string") return null
  if (typeof value === "number" && !Number.isFinite(value)) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export default  async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
 
  try {
    if (req.method!=="POST") {
      return res.status(405).json({ message: "Method not allowed" })
    }
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = session.userId;
    const {content, taskId, type, projectId, baseTaskUpdatedAt, clientUpdatedAt} = req.body
    if (!content || !taskId || !type ) return res.status(400).json({message:"Missing Required Information"})

    let baseDate: Date | null = null
    if (baseTaskUpdatedAt !== undefined && baseTaskUpdatedAt !== null) {
      baseDate = parseTimestamp(baseTaskUpdatedAt)
      if (!baseDate) return res.status(400).json({ message: "Invalid baseTaskUpdatedAt" })
      if (typeof prisma.task?.findFirst === "function") {
        const task = await prisma.task.findFirst({
          where: {
            id: Number(taskId),
            project: taskWriteAccessWhere(userId, session.agentId ?? null, session.teamScope),
          },
          select: { id: true, status: true, updatedAt: true, createdAt: true },
        })
        const taskTimestamp = task?.updatedAt ?? task?.createdAt ?? null;
        if (!task || task.status === "Deleted" || (taskTimestamp && taskTimestamp.getTime() > baseDate.getTime())) {
          return res.status(200).json({ skipped: true, stale: true })
        }
      }
    }

    let clientDate: Date | null = null
    if (clientUpdatedAt !== undefined && clientUpdatedAt !== null) {
      clientDate = parseTimestamp(clientUpdatedAt)
      if (!clientDate) return res.status(400).json({ message: "Invalid clientUpdatedAt" })
      if (prisma.drafts?.findUnique) {
        const existing = await prisma.drafts.findUnique({
          where: {
            taskId_type_userId: {
              taskId,
              type,
              userId,
            },
          },
          select: { updatedAt: true },
        })
        if (existing?.updatedAt && existing.updatedAt.getTime() > clientDate.getTime()) {
          return res.status(200).json({ skipped: true, stale: true })
        }
      }
    }

    const timestampFields = clientDate ? { updatedAt: clientDate } : {}

    const draft = await prisma.drafts.upsert({
      where: {
        taskId_type_userId: {
          taskId,
          type,
          userId,
        },
      },
      create: {
        userId,
        taskId,
        type,
        projectId,
        saved: false,
        content,
        ...timestampFields,
      },
      update: {
        projectId,
        saved: false,
        content,
        ...timestampFields,
      },
    })

    return res.status(200).json(draft)

  } catch (error) {
      console.error("[drafts/updateDraft] request failed")
      return res.status(500).json(error)
  }
}
