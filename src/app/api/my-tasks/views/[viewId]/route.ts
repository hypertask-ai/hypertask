import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { mergeMyTasksViewConfigUpdate } from "@/lib/myTasks/viewConfigMerge";
import {
  myTasksViewSelect,
  serializeMyTasksView,
} from "@/utils/controllers/tasks/myTasksViews";
import { authorizeMyTasksViewsRequest } from "../auth";
import { viewConfigPatchSchema, viewNameSchema } from "../../_lib/schemas";

export const runtime = "nodejs";

const viewUpdateBodySchema = z.object(
  {
    name: viewNameSchema.optional(),
    config: z.unknown().optional(),
    configPatch: viewConfigPatchSchema.optional(),
    isDefault: z.boolean({ error: "isDefault must be boolean" }).optional(),
  },
  { error: "A JSON body is required" },
);

const databaseId = (value: string): number | null => {
  if (!/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
};

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ viewId: string }> },
) {
  try {
    const auth = await authorizeMyTasksViewsRequest(request);
    if ("response" in auth) return auth.response;
    const viewId = databaseId((await params).viewId);
    if (!viewId) {
      return NextResponse.json({ error: "A valid view id is required" }, { status: 400 });
    }
    const parsed = viewUpdateBodySchema.safeParse(await request.json().catch((error: unknown) => {
      console.warn("[my-tasks-views] Could not parse the request body", error instanceof Error ? error.name : "unknown");
      return null;
    }));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "A JSON body is required" },
        { status: 400 },
      );
    }

    const { name, config: fullConfig, configPatch, isDefault } = parsed.data;
    const data: Prisma.MyTasksViewUpdateManyMutationInput = {};
    if (name !== undefined) data.name = name;
    if (fullConfig !== undefined && configPatch !== undefined) {
      return NextResponse.json(
        { error: "Send config or configPatch, not both" },
        { status: 400 },
      );
    }
    if (isDefault !== undefined) data.isDefault = isDefault;
    if (Object.keys(data).length === 0 && fullConfig === undefined && configPatch === undefined) {
      return NextResponse.json({ error: "No supported fields supplied" }, { status: 400 });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: number; config: Prisma.JsonValue }>
      >`
        SELECT id, config FROM "MyTasksView"
        WHERE id = ${viewId} AND "userId" = ${auth.userId}
        FOR UPDATE
      `;
      const existing = locked[0];
      if (!existing) return null;
      if (configPatch || fullConfig !== undefined) {
        data.config = mergeMyTasksViewConfigUpdate({
          existingConfig: existing.config,
          fullConfig,
          configPatch: configPatch ?? null,
        }) as unknown as Prisma.InputJsonValue;
      }
      if (data.isDefault === true) {
        await tx.myTasksView.updateMany({
          where: { userId: auth.userId, isDefault: true, id: { not: viewId } },
          data: { isDefault: false },
        });
      }
      return tx.myTasksView.update({
        where: { id: viewId },
        data,
        select: myTasksViewSelect,
      });
    });
    if (!updated) return NextResponse.json({ error: "View not found" }, { status: 404 });
    return NextResponse.json({ view: serializeMyTasksView(updated) });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json(
        { error: "Another view was set as default; try again" },
        { status: 409 },
      );
    }
    console.error("[my-tasks-views] update failed", error);
    return NextResponse.json({ error: "Unable to update view" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ viewId: string }> },
) {
  try {
    const auth = await authorizeMyTasksViewsRequest(request);
    if ("response" in auth) return auth.response;
    const viewId = databaseId((await params).viewId);
    if (!viewId) {
      return NextResponse.json({ error: "A valid view id is required" }, { status: 400 });
    }

    const result = await prisma.myTasksView.deleteMany({
      where: { id: viewId, userId: auth.userId },
    });
    if (result.count === 0) {
      return NextResponse.json({ error: "View not found" }, { status: 404 });
    }
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error("[my-tasks-views] delete failed", error);
    return NextResponse.json({ error: "Unable to delete view" }, { status: 500 });
  }
}
