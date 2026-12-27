import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getRequestBaseUrl } from "@/lib/auth/requestBaseUrl";
import { FEATURE_FLAG_QA_USER } from "@/lib/flags";
import prisma from "@/lib/prisma";
import { getRedis } from "@/lib/redis";

const qaArmBodySchema = z.object({
  type: z.enum(["welcome", "agent_nudge"]).default("welcome"),
  email: z.string(),
});

export async function POST(request: NextRequest) {
  try {
    const session = await getSessionUser(request.headers);
    if (session?.userId !== FEATURE_FLAG_QA_USER.userId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { email: true } });
    if (user?.email !== FEATURE_FLAG_QA_USER.email) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const origin = request.headers.get("origin");
    if (session.source !== "cli-bearer" && (!origin || origin !== new URL(getRequestBaseUrl(request)).origin)) {
      return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
    }
    const rawBody = await request.json().catch((error: unknown) => {
      console.warn("[onboarding/qa-arm] invalid JSON body", { errorName: error instanceof Error ? error.name : "UnknownError" });
      return undefined;
    });
    if (rawBody === undefined) {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = qaArmBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const invalidType = parsed.error.issues.some((issue) => issue.path[0] === "type");
      return NextResponse.json(
        { error: invalidType ? "Invalid email type" : "Invalid email address" },
        { status: 400 },
      );
    }
    const email = parsed.data.email.trim().toLowerCase();
    if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }
    if (await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } })) {
      return NextResponse.json({ error: "Email address already registered" }, { status: 409 });
    }
    const redis = await getRedis();
    await redis.set(`onboarding:qa-armed:${email}`, "1", "EX", 2 * 60 * 60);
    return NextResponse.json({ armed: true });
  } catch (error) {
    console.error("[onboarding/qa-arm] failed", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
