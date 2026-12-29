import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { announcementAdminDenial } from "@/lib/admin/requireAnnouncementAdmin";

export const runtime = "nodejs";

const headersSchema = z.object({ authorization: z.string() });

export async function GET(request: NextRequest) {
  try {
    const parsed = headersSchema.safeParse({ authorization: request.headers.get("authorization") });
    if (!parsed.success) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const denial = await announcementAdminDenial(parsed.data.authorization);
    if (denial) return NextResponse.json({ error: denial.error }, { status: denial.status });
    const announcements = await prisma.announcments.findMany({
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json(announcements);
  } catch (error) {
    console.log("[admin/announcements/getAnnouncements] request failed", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

const methodNotAllowed = async () =>
  NextResponse.json({ error: "Method not allowed" }, { status: 405, headers: { Allow: "GET" } });

export const HEAD = methodNotAllowed;
export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = methodNotAllowed;
