import type { DraftType } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import prisma from "@/lib/prisma";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const draftSchema = z.object({
  content: z.custom<string>(Boolean),
  taskId: z.custom<number>(Boolean),
  type: z.custom<DraftType>(Boolean),
  baseTaskUpdatedAt: z.unknown().optional(),
  clientUpdatedAt: z.unknown().optional(),
});

const timestampSchema = z
  .union([z.number(), z.string()])
  .transform((value) => new Date(value))
  .refine((date) => !Number.isNaN(date.getTime()));

const skipped = () => NextResponse.json({ skipped: true, stale: true });

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, session) => {
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { userId } = session;
    const body = draftSchema.safeParse(await request.json());
    if (!body.success) return NextResponse.json({ message: "Missing Required Information" }, { status: 400 });
    const { content, taskId, type, baseTaskUpdatedAt, clientUpdatedAt } = body.data;

    try {
      const base = timestampSchema.nullish().safeParse(baseTaskUpdatedAt);
      if (!base.success) return NextResponse.json({ message: "Invalid baseTaskUpdatedAt" }, { status: 400 });

      const task = await prisma.task.findFirst({
        where: {
          id: Number(taskId),
          project: taskWriteAccessWhere(userId, session.agentId ?? null, session.teamScope),
        },
        select: { id: true, projectId: true, status: true, updatedAt: true, createdAt: true },
      });
      if (!task || task.status === "Deleted") return skipped();
      const taskTimestamp = task.updatedAt ?? task.createdAt;
      if (base.data && taskTimestamp && taskTimestamp.getTime() > base.data.getTime()) return skipped();

      const draftKey = { taskId_type_userId: { taskId: task.id, type, userId } };
      const client = timestampSchema.nullish().safeParse(clientUpdatedAt);
      if (!client.success) return NextResponse.json({ message: "Invalid clientUpdatedAt" }, { status: 400 });
      if (client.data) {
        const existing = await prisma.drafts.findUnique({ where: draftKey, select: { updatedAt: true } });
        if (existing?.updatedAt && existing.updatedAt.getTime() > client.data.getTime()) return skipped();
      }

      const fields = { projectId: task.projectId, saved: false, content, ...(client.data ? { updatedAt: client.data } : {}) };
      const draft = await prisma.drafts.upsert({
        where: draftKey,
        create: { userId, taskId: task.id, type, ...fields },
        update: fields,
      });
      return NextResponse.json(draft);
    } catch (error) {
      console.error("[drafts/updateDraft] request failed");
      return NextResponse.json(error, { status: 500 });
    }
  },
}, { authorizationEndpoint: "shared-session" });
