import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { IReminder } from "@/models/model";
import invokeReminder from '@/utils/controllers/reminders/invokeReminder';

export const runtime = "nodejs";

const bodySchema = z.object({ reminder: z.object({ id: z.coerce.number().int().positive() }) });

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({ POST: async () => async (request, session) => {
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

  const body = bodySchema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ message: "Missing required information" }, { status: 400 });
  }
  const reminderId = body.data.reminder.id;

  try {
    const reminder = await prisma.reminder.findFirst({
      where: { id: reminderId, userId: session.userId, status: "Normal" },
    })
    if (!reminder) return NextResponse.json({ message: "Reminder not found" }, { status: 404 });

    await invokeReminder(reminder as unknown as IReminder)
    return NextResponse.json(reminder);
  } catch (error) {
    console.error("[reminders/invokeReminder] request failed")
    return NextResponse.json({ message: "Could not invoke reminder" }, { status: 500 });
  }
} }, { authorizationEndpoint: "shared-session" });
