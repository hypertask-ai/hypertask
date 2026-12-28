

import prisma from "@/lib/prisma";


import type { NextRequest } from "next/server";
import { allMethods, res } from "@/lib/api/legacyRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const handler = async (req: NextRequest) => {
    if (req.method === "GET") {
        const session = await getSessionUser(req.headers);
        if (!session) {
          return res.status(401).json({ message: "Unauthorized" });
        }
        try {
            const taskId = new URL(req.url).searchParams.get("taskId");

            if (!taskId) return res.status(400).json({message:"Missing Required Task ID"})

            const task = await prisma.task.findFirst({
                where: { id: parseInt(taskId as string), project: projectContentAccessWhere(session.userId) },
                select: { id: true },
            });
            if (!task) return res.status(404).json({ message: "Task not found" });

            const priority=  await prisma.priority.findFirst({
                where:{
                    taskId:parseInt(taskId as string) 
                }
            })
            
            return res.status(200).json(priority);
        } catch (error) {
            console.error("[priority/getByTask] request failed");
            return res.status(400).json({ message: JSON.stringify(error) });
        }
    } else {
        return res.status(405).json({ message: "Method not allowed" });
    }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
