import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import prisma from "@/lib/prisma";
import update_or_create_user from "@/utils/controllers/users/update_or_create_user";

export const runtime = "nodejs";

const updateUserSchema = z.looseObject({ user: z.unknown().optional(), shouldSkipInteractive: z.custom<boolean>().optional() });

const updateUser: TaskWriteRoute = async (request, session) => {
  try {
    const sessionUser = session && await prisma.user.findUnique({
      where: { id: session.userId },
      select: { email: true },
    });
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
    }

    const parsed = updateUserSchema.safeParse(await request.json());
    if (!parsed.success) throw parsed.error;

    const { user, shouldSkipInteractive } = parsed.data;
    const update = await update_or_create_user(sessionUser.email, user, shouldSkipInteractive);

    return NextResponse.json(update.res, { status: update.status });
  } catch (error) {
    console.error("[users/update] request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers(
  { "*": async () => updateUser },
  { authorizationEndpoint: "shared-session" },
);
