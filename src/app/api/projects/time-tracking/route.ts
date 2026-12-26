import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import {
  projectTimeTrackingResponse,
  projectTimeTrackingUpdate,
  projectTimeTrackingUpdateGuard,
} from "@/lib/projectTimeTrackingSettings";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const timeTrackingBodySchema = z.object({
  projectId: z.union([z.number(), z.string()]).refine((value) => {
    const projectId = Number(value);
    return Number.isInteger(projectId) && projectId > 0;
  }),
  enabled: z.boolean().optional(),
  showTimeTotals: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const parsed = timeTrackingBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn(
        "[projects/time-tracking] Could not parse request body",
        error instanceof Error ? error.message : String(error),
      );
      return null;
    })
  );
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "projectId and a time-tracking setting are required",
      },
      { status: 400 }
    );
  }
  const body = parsed.data;
  const projectId = Number(body.projectId);
  const data = projectTimeTrackingUpdate(body);
  if (!data) {
    return NextResponse.json(
      {
        success: false,
        error: "projectId and a time-tracking setting are required",
      },
      { status: 400 }
    );
  }

  const result = await prisma.project.updateMany({
    where: {
      id: projectId,
      ...getProjectWhere(session.userId),
      ...projectTimeTrackingUpdateGuard(data),
    },
    data,
  });

  if (result.count === 0) {
    return NextResponse.json(
      { success: false, error: "Board not found or access denied" },
      { status: 404 }
    );
  }

  return NextResponse.json(projectTimeTrackingResponse(data));
}
