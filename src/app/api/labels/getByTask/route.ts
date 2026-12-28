
import type { NextRequest } from "next/server";
import { allMethods, res } from "@/lib/api/legacyRoute";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";



export const runtime = "nodejs";

const handler = async (req: NextRequest) => {
 
    const session = await getSessionUser(req.headers);
    if (!session) return res.status(401).json({ message: "Unauthorized" });
    const taskId = new URL(req.url).searchParams.get("taskId");
    if (!taskId) return res.status(400).json({message:"Missing Required Information"})
    const task = await prisma.task.findFirst({
        where: { id: parseInt(taskId as string), project: projectContentAccessWhere(session.userId) },
        select: { id: true },
    });
    if (!task) return res.status(404).json({ message: "Task not found" });
    const taskLabels = await prisma.taskLabel.findMany({
        where:{
            taskId:parseInt(taskId as string)
        },
        include:{label:true},
        relationLoadStrategy: "join",
    })
    return res.status(200).json(taskLabels)

};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
