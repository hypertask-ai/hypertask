import fetchUrls, { resolveTicketUrls } from '@/utils/controllers/urls/fetchUrls';
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { NextRequest } from "next/server";
import { allMethods, res } from "@/lib/api/legacyRoute";


export const runtime = "nodejs";

const handler = async (req: NextRequest) => {
    if (req.method === "GET") {
        try {
            const session = await getSessionUser(req.headers);
            if (!session) return res.status(401).json({ message: "Unauthorized" });
            const { searchParams } = new URL(req.url);
            const taskId = searchParams.get("taskId");
            const commentId = searchParams.get("commentId") ?? undefined;
            if (!taskId) {
                return res.status(400).json({ message: "User id is required" });
            }
            const task = await prisma.task.findFirst({
                where: { id: parseInt(taskId as string), project: projectContentAccessWhere(session.userId) },
                select: { id: true },
            });
            if (!task) return res.status(404).json({ message: "Task not found" });
            const response = await fetchUrls(taskId, commentId as string, true);
         
            const urls = response.status === 200 && Array.isArray(response.json)
                ? await resolveTicketUrls(response.json, session.userId)
                : response.json;
            return res.status(response.status).json(urls);
        } catch (error) {
            console.error("[urls/fetchUrls] request failed");
            return res.status(500).json({ message: "Internal server error" });
        }
    } else {
        return res.status(405).json({ message: "Method not allowed" });
    }
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
