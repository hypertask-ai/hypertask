import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const stalenessBodySchema = z.object({
  projectId: z.union([z.number(), z.string()]).refine((value) => {
    const projectId = Number(value);
    return Number.isInteger(projectId) && projectId > 0;
  }),
  enabled: z.boolean(),
  warnDays: z.number().optional(),
  hotDays: z.number().optional(),
  nudgeEnabled: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const parsed = stalenessBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn(
        "[projects/staleness] Could not parse request body",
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
  const warnDays = body.warnDays;
  const hotDays = body.hotDays;
  const nudgeEnabled = body.nudgeEnabled;
  if (
    (warnDays !== undefined &&
      (!Number.isInteger(warnDays) || warnDays <= 0 || warnDays > 36500)) ||
    (hotDays !== undefined &&
      (!Number.isInteger(hotDays) || hotDays <= 0 || hotDays > 36500))
  ) {
    return NextResponse.json(
      {
        success: false,
        error: "warnDays and hotDays must be positive whole numbers",
      },
      { status: 400 }
    );
  }

  return prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: {
        id: projectId,
        ...getProjectWhere(session.userId),
      },
      select: {
        staleWarnDays: true,
        staleHotDays: true,
        staleNudgeEnabled: true,
      },
    });
    if (!project) {
      return NextResponse.json(
        { success: false, error: "Board not found or access denied" },
        { status: 404 }
      );
    }

    const effectiveWarnDays = warnDays ?? project.staleWarnDays ?? 7;
    const effectiveHotDays = hotDays ?? project.staleHotDays ?? 20;
    if (effectiveWarnDays >= effectiveHotDays) {
      return NextResponse.json(
        { success: false, error: "warnDays must be less than hotDays" },
        { status: 400 }
      );
    }

    const effectiveNudgeEnabled = body.enabled
      ? (nudgeEnabled ?? project.staleNudgeEnabled)
      : false;

    const result = await tx.project.updateMany({
      where: {
        id: projectId,
        ...getProjectWhere(session.userId),
      },
      data: {
        stalenessEnabled: body.enabled,
        ...(warnDays === undefined ? {} : { staleWarnDays: warnDays }),
        ...(hotDays === undefined ? {} : { staleHotDays: hotDays }),
        staleNudgeEnabled: effectiveNudgeEnabled,
      },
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
      warnDays: warnDays ?? project.staleWarnDays,
      hotDays: hotDays ?? project.staleHotDays,
      nudgeEnabled: effectiveNudgeEnabled,
    });
  });
}
