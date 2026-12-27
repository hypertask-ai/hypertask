import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getAllPinned } from "@/utils/controllers/savedContent/getAllPinned";
import { getAllStarred } from "@/utils/controllers/savedContent/getAllStarred";

export const runtime = "nodejs";

const bodySchema = z.object({ pinned: z.unknown().optional() });

async function handler(request: Request) {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const text = await request.text();
    const isJson = request.headers.get("content-type")?.includes("json");
    const body = bodySchema.safeParse(text && isJson ? JSON.parse(text) : {});
    if (!body.success) return NextResponse.json({ message: "Invalid body" }, { status: 400 });

    const { status, json } = await (body.data.pinned ? getAllPinned : getAllStarred)(session.userId);
    return NextResponse.json(json, { status });
  } catch (error) {
    console.error("[savedContent/getAll] request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ message: JSON.stringify(error) }, { status: 400 });
  }
}

export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as PATCH, handler as DELETE, handler as OPTIONS };
