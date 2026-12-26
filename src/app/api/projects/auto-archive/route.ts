import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const AUTO_ARCHIVE_DEFAULT_DAYS = 180;

const autoArchiveBodySchema = z.object({
  projectId: z.union([z.number(), z.string()]).refine((value) => {
    const projectId = Number(value);
    return Number.isInteger(projectId) && projectId > 0;
  }),
  enabled: z.boolean(),
  days: z.number().optional(),
});

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const parsed = autoArchiveBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn(
        "[projects/auto-archive] Could not parse request body",
        error instanceof Error ? error.message : String(error),
      );
      return null;
    })
  );
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "projectId and enabled are required" },
      { status: 400 }
    );
  }
  const body = parsed.data;
  const projectId = Number(body.projectId);
  const days = body.days;
  if (
    body.enabled &&
    days !== undefined &&
    (!Number.isInteger(days) || days <= 0 || days > 36500)
  ) {
    return NextResponse.json(
      { success: false, error: "days must be between 1 and 36500" },
      { status: 400 }
    );
  }
  const autoArchiveAfterDays = body.enabled
    ? (days ?? AUTO_ARCHIVE_DEFAULT_DAYS)
    : null;

  const result = await prisma.project.updateMany({
    where: {
      id: projectId,
      ...getProjectWhere(session.userId),
    },
    data: { autoArchiveAfterDays },
  });

  if (result.count === 0) {
    return NextResponse.json(
      { success: false, error: "Board not found or access denied" },
      { status: 404 }
    );
  }

  return NextResponse.json({
    success: true,
    enabled: body.enabled,
    autoArchiveAfterDays,
  });
}
