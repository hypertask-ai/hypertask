import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { parseMyTasksViewConfig } from "@/models/MyTasksView";
import {
  getMyTasksViews,
  MAX_MY_TASKS_VIEWS,
  myTasksViewSelect,
  serializeMyTasksView,
} from "@/utils/controllers/tasks/myTasksViews";
import { authorizeMyTasksViewsRequest } from "./auth";
import { VIEW_NAME_ERROR, viewNameSchema } from "../_lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MY_TASKS_VIEW_CREATE_LOCK_NAMESPACE = 6_422;

const viewCreateBodySchema = z.object({
  name: viewNameSchema,
  config: z.unknown().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const auth = await authorizeMyTasksViewsRequest(request);
    if ("response" in auth) return auth.response;
    return NextResponse.json({ views: await getMyTasksViews(auth.userId) });
  } catch (error) {
    console.error("[my-tasks-views] list failed", error);
    return NextResponse.json({ error: "Unable to load views" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authorizeMyTasksViewsRequest(request);
    if ("response" in auth) return auth.response;
    const parsed = viewCreateBodySchema.safeParse(await request.json().catch((error: unknown) => {
      console.warn("[my-tasks/views] Could not parse request body", error instanceof Error ? error.name : "unknown");
      return null;
    }));
    if (!parsed.success) {
      return NextResponse.json({ error: VIEW_NAME_ERROR }, { status: 400 });
    }
    const { name, config } = parsed.data;

    const view = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(
          ${MY_TASKS_VIEW_CREATE_LOCK_NAMESPACE}::int,
          ${auth.userId}::int
        )
      `;
      const aggregate = await tx.myTasksView.aggregate({
        where: { userId: auth.userId },
        _count: true,
        _max: { position: true },
      });
      if (aggregate._count >= MAX_MY_TASKS_VIEWS) return null;
      return tx.myTasksView.create({
        data: {
          userId: auth.userId,
          name,
          position: (aggregate._max.position ?? -1) + 1,
          config: parseMyTasksViewConfig(config) as unknown as Prisma.InputJsonValue,
        },
        select: myTasksViewSelect,
      });
    });
    if (!view) {
      return NextResponse.json(
        { error: `You can save up to ${MAX_MY_TASKS_VIEWS} My Tasks views` },
        { status: 400 },
      );
    }
    return NextResponse.json({ view: serializeMyTasksView(view) }, { status: 201 });
  } catch (error) {
    console.error("[my-tasks-views] create failed", error);
    return NextResponse.json({ error: "Unable to create view" }, { status: 500 });
  }
}
