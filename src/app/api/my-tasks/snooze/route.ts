import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { setMyTasksSnooze } from "@/utils/controllers/tasks/myTasksSnooze";
import { myTasksIdSchema, snoozeUntilSchema } from "../_lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const snoozeBodySchema = z.object(
  {
    assignmentId: myTasksIdSchema,
    taskId: myTasksIdSchema,
    snoozeUntil: snoozeUntilSchema,
  },
  { error: "Invalid body" },
);

export async function POST(request: NextRequest) {
  try {
    const userId = (await getSessionUser(request.headers))?.userId;
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const parsed = snoozeBodySchema.safeParse(await request.json().catch((error: unknown) => {
      console.warn("[my-tasks/snooze] Could not parse request body", error instanceof Error ? error.name : "unknown");
      return null;
    }));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid body" },
        { status: 400 },
      );
    }

    const { assignmentId, taskId, snoozeUntil } = parsed.data;
    const result = await setMyTasksSnooze({ userId, assignmentId, taskId, snoozeUntil });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("[my-tasks/snooze] failed", error);
    return NextResponse.json({ error: "Unable to snooze task" }, { status: 500 });
  }
}
