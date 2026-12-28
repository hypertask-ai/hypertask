import { getSessionUser } from "@/lib/auth/getSessionUser";
import commentsGetByTask from "@/utils/controllers/comments/getByTask";
import type { NextRequest } from "next/server";
import { allMethods, res } from "@/lib/api/legacyRoute";

export const runtime = "nodejs";

const handler = async (req: NextRequest) => {
  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const taskId = Number(new URL(req.url).searchParams.getAll("taskId").join());
    if (!Number.isInteger(taskId) || taskId < 1) {
      return res.status(400).json({ message: "Task id is required" });
    }
    const session = await getSessionUser(req.headers);
    if (!session) return res.status(401).json({ message: "Unauthorized" });

    const response = await commentsGetByTask(session.userId, String(taskId));
    return res.status(response.status).json(response.json);
  } catch (error) {
    console.error("GET /api/comments/getByTask failed", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(async (req) => {
  const response = await handler(req);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie");
  return response;
});
