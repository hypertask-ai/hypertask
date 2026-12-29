import {
  createManualEntry,
  deleteEntry,
  elapsedSeconds,
  listEntries,
  TimeTrackingDisabledError,
  updateEntry,
} from "@/lib/timeTracking";
import { parseTimeMinutes } from "@/lib/timeManualEntry";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getTimeRequestUser, parseTaskId, validateTimeTaskAccess } from "../_lib";
import {
  optionalTimeDateSchema,
  positiveIntegerId,
  requiredTimeDateSchema,
  timeMinutesSchema,
  timeNoteSchema,
  timezoneOffsetMinutesSchema,
} from "../_lib/schemas";
import type { TaskId, UserId } from "@/lib/ids";

const manualEntryBodySchema = z.object({
  taskId: positiveIntegerId("taskId"),
  minutes: timeMinutesSchema,
  date: requiredTimeDateSchema,
  note: timeNoteSchema,
  timezoneOffsetMinutes: timezoneOffsetMinutesSchema,
});

const entryUpdateBodySchema = z.object({
  entryId: positiveIntegerId("entryId"),
  minutes: timeMinutesSchema,
  date: optionalTimeDateSchema,
  note: timeNoteSchema,
  timezoneOffsetMinutes: timezoneOffsetMinutesSchema,
});

const entryDeleteBodySchema = z.object({
  entryId: positiveIntegerId("entryId"),
});

const notFoundResponse = () =>
  NextResponse.json(
    { success: false, error: "Time entry not found or access denied" },
    { status: 404 }
  );

type ListedEntries = NonNullable<Awaited<ReturnType<typeof listEntries>>>;
type BrandedEntries = Omit<ListedEntries, "entries"> & {
  entries: Array<ListedEntries["entries"][number] & { userId: UserId }>;
};

const serializeEntry = <T extends {
  id: number;
  userId: UserId;
  note: string | null;
  startedAt: Date;
  endedAt: Date | null;
  pausedAt: Date | null;
  createdAt: Date;
  userName: string;
}>(entry: T) => ({
  id: entry.id,
  userId: entry.userId,
  userName: entry.userName,
  note: entry.note,
  startedAt: entry.startedAt,
  endedAt: entry.endedAt,
  pausedAt: entry.pausedAt,
  createdAt: entry.createdAt,
  seconds: elapsedSeconds(entry.startedAt, entry.endedAt, entry.pausedAt),
});

export async function GET(request: NextRequest) {
  const auth = await getTimeRequestUser(request);
  if (auth.response) return auth.response;

  const taskId = parseTaskId(request.nextUrl.searchParams.get("taskId"));
  if (!taskId) {
    return NextResponse.json(
      { success: false, error: "taskId must be a positive integer" },
      { status: 400 }
    );
  }

  const result = await listEntries(auth.userId, taskId as TaskId) as BrandedEntries | null;
  if (!result) return notFoundResponse();

  return NextResponse.json({
    success: true,
    canManage: result.canManage,
    entries: result.entries.map(serializeEntry),
  });
}

export async function POST(request: NextRequest) {
  const auth = await getTimeRequestUser(request);
  if (auth.response) return auth.response;

  const parsed = manualEntryBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[time-entries] invalid POST JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message ?? "Invalid request body" },
      { status: 400 }
    );
  }
  const body = parsed.data;
  const { taskId, date, note, timezoneOffsetMinutes } = body;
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
    const entry = await createManualEntry(
      auth.userId,
      taskId as TaskId,
      date,
      minutes,
      timezoneOffsetMinutes,
      note
    );
    return NextResponse.json({
      success: true,
      entry: {
        id: entry.id,
        taskId: entry.taskId,
        userId: entry.userId,
        note: entry.note,
        startedAt: entry.startedAt.toISOString(),
        endedAt: entry.endedAt?.toISOString() ?? null,
      },
    });
  } catch (error) {
    if (error instanceof TimeTrackingDisabledError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 403 }
      );
    }
    if (error instanceof RangeError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 400 }
      );
    }
    throw error;
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await getTimeRequestUser(request);
  if (auth.response) return auth.response;

  const parsed = entryUpdateBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[time-entries] invalid PATCH JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message ?? "Invalid request body" },
      { status: 400 }
    );
  }
  const body = parsed.data;
  const { entryId, date, note, timezoneOffsetMinutes } = body;
  const minutes = parseTimeMinutes(body?.minutes);
  if (minutes === null) {
    return NextResponse.json(
      { success: false, error: "minutes must be an integer from 1 to 1440" },
      { status: 400 }
    );
  }

  try {
    const entry = await updateEntry(
      auth.userId,
      entryId,
      minutes,
      date,
      timezoneOffsetMinutes,
      note
    );
    if (!entry) return notFoundResponse();
    return NextResponse.json({ success: true, entry: serializeEntry(entry as typeof entry & { userId: UserId }) });
  } catch (error) {
    if (error instanceof RangeError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 400 }
      );
    }
    throw error;
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await getTimeRequestUser(request);
  if (auth.response) return auth.response;

  const parsed = entryDeleteBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[time-entries] invalid DELETE JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "entryId must be a positive integer" },
      { status: 400 }
    );
  }
  const { entryId } = parsed.data;

  const deleted = await deleteEntry(auth.userId, entryId);
  if (!deleted) return notFoundResponse();
  return NextResponse.json({ success: true });
}
