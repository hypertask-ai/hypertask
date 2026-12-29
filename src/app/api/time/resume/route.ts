import { resumeTimer, TimeTrackingDisabledError } from "@/lib/timeTracking";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getTimeRequestUser, validateTimeTaskAccess } from "../_lib";
import { positiveIntegerId } from "../_lib/schemas";
import type { TaskId } from "@/lib/ids";

const timerBodySchema = z.object({ taskId: positiveIntegerId("taskId") });

export async function POST(request: NextRequest) {
  const auth = await getTimeRequestUser(request);
  if (auth.response) return auth.response;

  const parsed = timerBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[time-resume] invalid JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "taskId must be a positive integer" },
      { status: 400 }
    );
  }
  const { taskId } = parsed.data;

  const accessError = await validateTimeTaskAccess(auth.userId, taskId as TaskId);
  if (accessError) return accessError;

  try {
    const entry = await resumeTimer(auth.userId, taskId as TaskId);
    return NextResponse.json({ success: true, entry });
  } catch (error) {
    if (error instanceof TimeTrackingDisabledError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 403 }
      );
    }
    throw error;
  }
}
