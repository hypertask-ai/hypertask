import { logMinutes, TimeTrackingDisabledError } from "@/lib/timeTracking";
import { parseTimeMinutes } from "@/lib/timeManualEntry";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getTimeRequestUser, validateTimeTaskAccess } from "../_lib";
import { positiveIntegerId, timeMinutesSchema } from "../_lib/schemas";
import type { TaskId } from "@/lib/ids";

const logBodySchema = z.object({
  taskId: positiveIntegerId("taskId"),
  minutes: timeMinutesSchema,
});

export async function POST(request: NextRequest) {
  const auth = await getTimeRequestUser(request);
  if (auth.response) return auth.response;

  const parsed = logBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[time-log] invalid JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message ?? "Invalid request body" },
      { status: 400 }
    );
  }
  const body = parsed.data;
  const { taskId } = body;
  const minutes = parseTimeMinutes(body?.minutes);
  if (minutes === null) {
    return NextResponse.json(
      { success: false, error: "minutes must be an integer from 1 to 1440" },
      { status: 400 }
    );
  }

  const accessError = await validateTimeTaskAccess(auth.userId, taskId as TaskId);
  if (accessError) return accessError;

  try {
    const entry = await logMinutes(auth.userId, taskId as TaskId, minutes);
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
