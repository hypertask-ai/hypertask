import type { NextRequest } from "next/server";
import { allMethods, res } from "@/lib/api/legacyRoute";

import assigneesGetAll from "@/utils/controllers/assignees/getAll";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const handler = async (req: NextRequest) => {
  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const taskId = Number(new URL(req.url).searchParams.getAll("taskId").join());
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ message: "Missing Task Id" });
    }
    const session = await getSessionUser(req.headers);
    if (!session) return res.status(401).json({ message: "Unauthorized" });

    const task = await prisma.task.findFirst({
      where: {
        id: taskId,
        status: { not: "Deleted" },
        project: getProjectWhere(session.userId),
      },
      select: { id: true },
    });
    if (!task) return res.status(404).json({ message: "Task not found" });

    const response = await assigneesGetAll(String(taskId), session.userId);
    return res.status(response.status).json(response.json);
  } catch (error) {
    console.error("GET /api/assignees/getAll failed", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
