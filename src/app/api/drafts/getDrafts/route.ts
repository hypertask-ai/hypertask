
import type { NextRequest } from "next/server";
import { z } from "zod";
import { allMethods, readJsonBody, res } from "@/lib/api/legacyRoute";
import getDraftsController from '@/utils/controllers/drafts/getDraftsController';
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";



export const runtime = "nodejs";

const bodySchema = z.object({ taskId: z.any() }).partial();

const handler = async (req: NextRequest) => {
 
    
  try {
    if (req.method!=="POST")return res.status(405).json({ message: "Method not allowed" });
    const session = await getSessionUser(req.headers);
    if (!session) return res.status(401).json({ message: "Unauthorized" });
    const parsed = bodySchema.safeParse(await readJsonBody(req));
    const taskId = parsed.data?.taskId;
    const userId = session.userId;
    if (!taskId) return res.status(400).json({message:"Missing TaskId"})

    const task = await prisma.task.findFirst({
      where: { id: Number(taskId), project: projectContentAccessWhere(userId) },
      select: { id: true },
    });
    if (!task) return res.status(404).json({ message: "Task not found" });
    const drafts = await getDraftsController(task.id, userId)
    return res.status(200).json(drafts)
    
  } catch (error) {
      console.error("[drafts/getDrafts] request failed")
      return res.status(500).json(error)
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
