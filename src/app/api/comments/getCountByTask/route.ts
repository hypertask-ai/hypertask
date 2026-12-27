import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import commentsGetCountByTask from "@/utils/controllers/comments/getCountByTask";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

export async function GET(request: Request) {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers });

    const taskId = new URL(request.url).searchParams.get("taskId");
    if (!taskId) return NextResponse.json({ message: "Missing Required ID" }, { status: 405, headers });

    const { status, json } = await commentsGetCountByTask(taskId, session.userId);
    return NextResponse.json(json, { status, headers });
  } catch (error) {
    console.error("[comments/getCountByTask] request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers });
  }
}

const methodNotAllowed = async () => NextResponse.json({ message: "Method not allowed" }, { status: 405, headers });

export { methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT, methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS };
