import { NextResponse } from "next/server";
import { z } from "zod";

import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { readJsonBody } from "@/lib/mcp/readJsonBody";
import { parseProjectId, type ProjectId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const bodySchema = z.object({
  favorites: z.array(z.object({ projectId: z.unknown() }).catch({ projectId: null })),
});

const missingInformation = () =>
  NextResponse.json({ message: "Missing Required information" }, { status: 400 });

export async function PUT(request: Request): Promise<NextResponse> {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const userId = session.userId;

  const bodyResult = await readJsonBody<unknown>(request, {
    invalidJson: () => new NextResponse("Invalid JSON", { status: 400 }),
    invalidObject: missingInformation,
  });
  if (!bodyResult.ok) return bodyResult.response;
  const parsed = bodySchema.safeParse(bodyResult.body);
  if (!parsed.success) return missingInformation();
  const { favorites } = parsed.data;
  if (favorites.length > 10) {
    return NextResponse.json({ message: "Too many favorites (max 10)" }, { status: 400 });
  }

  const setting = await prisma.userSetting.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!setting) {
    return NextResponse.json({ message: "User settings not found" }, { status: 404 });
  }
  const userSettingId = setting.id;

  const seen = new Set<ProjectId>();
  const clean: { projectId: ProjectId; index: number }[] = [];
  for (const f of favorites) {
    const parsedId = parseProjectId(Number(f.projectId));
    if (!parsedId.ok || seen.has(parsedId.value)) continue;
    seen.add(parsedId.value);
    const pos = clean.length;
    clean.push({ projectId: parsedId.value, index: pos >= 9 ? 0 : pos + 1 });
  }

  if (clean.length > 0) {
    const allowed = await prisma.project.findMany({
      where: { id: { in: clean.map((f) => f.projectId) }, ...getProjectWhere(userId) },
      select: { id: true },
    });
    if (allowed.length !== clean.length) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
  }

  try {
    await prisma.$transaction([
      prisma.favorites.deleteMany({ where: { userSettingId } }),
      prisma.favorites.createMany({
        data: clean.map((f) => ({
          userSettingId,
          projectId: f.projectId,
          index: f.index,
        })),
      }),
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[favorites/reorderFavorites] request failed");
    return NextResponse.json({ message: JSON.stringify(error) }, { status: 500 });
  }
}

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as POST,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
