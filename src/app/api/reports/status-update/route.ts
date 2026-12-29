import type { ProjectId, UserId } from "@/lib/ids";
import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { statusUpdateSchema } from "@/lib/api/bodySchemas";
import {
  generateStatusUpdateReport,
  StatusUpdateBoardNotFoundError,
  StatusUpdateGenerationError,
  StatusUpdatesDisabledError,
} from "@/utils/controllers/reports/statusUpdate";
import { NextRequest, NextResponse } from "next/server";

export const maxDuration = 120;

export async function POST(request: NextRequest) {
  return withAgentScopeRequest(request, () => generateStatusUpdate(request));
}

async function generateStatusUpdate(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch((error: unknown) => {
    console.warn("[reports/status-update] invalid JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  });
  const parsed = statusUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "projectId is required" },
      { status: 400 }
    );
  }

  try {
    const update = await generateStatusUpdateReport({
      projectId: parsed.data.projectId as ProjectId,
      userId: session.userId as UserId,
      actingAgentId: session.agentId ?? null,
      teamScope: session.teamScope,
      range: parsed.data.range,
    });
    return NextResponse.json({
      success: true,
      url: update.url,
      headline: update.headline,
    });
  } catch (error) {
    if (error instanceof StatusUpdateBoardNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof StatusUpdatesDisabledError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof StatusUpdateGenerationError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    throw error;
  }
}
