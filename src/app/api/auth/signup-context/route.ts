import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSignupContext, SIGNUP_CONTEXT_COOKIE, signupContextCookieOptions } from "@/lib/auth/signupAttributionContext";

export const runtime = "nodejs";

const signupContextBodySchema = z.looseObject({
  consent: z.enum(["all", "essential"]).nullish(),
  method: z.enum(["google", "magic_link"]).optional(),
  email: z.string().max(320).optional(),
  anonymousId: z.string().max(200).optional(),
  reason: z.string().max(64).optional(),
  attribution: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return new NextResponse(null, { status: 403 });
  const parsed = signupContextBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new NextResponse(null, { status: 400 });
  const input = parsed.data;
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip");
  const id = await createSignupContext(input, 600, request.headers.get("cookie"), ip);
  if (input.method === "google") {
    return NextResponse.json({ signupContextId: id });
  }
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(SIGNUP_CONTEXT_COOKIE, id ?? "", { ...signupContextCookieOptions, maxAge: id ? 600 : 0 });
  return response;
}
