
import type { NextRequest } from "next/server";
import { z } from "zod";
import { allMethods, readJsonBody, res } from "@/lib/api/legacyRoute";

import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { userCanAccessTaskContent } from "@/utils/controllers/tasks/assertTaskAccess";


export const runtime = "nodejs";

const bodySchema = z.object({ id: z.any() }).partial();

const handler = async (req: NextRequest) => {
    if (req.method === "POST") {
        const parsed = bodySchema.safeParse(await readJsonBody(req));
        const id = parsed.data?.id;
        try {
            const session = await getSessionUser(req.headers);
            if (!session) return res.status(401).json({ message: "Unauthorized" });
            if (!id) return res.status(400).json({ message: "Missing required information" });

            const follower = await prisma.follower.findUnique({ where: { id } });
            if (!follower) return res.status(404).json({ message: "Follower not found" });
            const ownsRow = follower.userId === session.userId;
            const canAccessTask = await userCanAccessTaskContent(session.userId, follower.taskId);
            if (!ownsRow && !canAccessTask) {
                return res.status(403).json({ message: "Forbidden" });
            }

            const deletedRecord = await prisma.follower.delete({
              where: {
                id,
              },
            });
        
            return res.status(200).json({ message: 'Record deleted', deletedRecord });
          } catch (error) {
            console.error("[follower/unFollowTask] request failed", error instanceof Error ? error.name : "unknown");
            return res.status(500).json({ error: 'Error deleting record' });
          }
        
    } else {
        return res.status(405).json({ message: "Method not allowed" });
    }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
