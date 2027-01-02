import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import prisma from "@/lib/prisma";
import { provisionFirstWorkspace } from "@/utils/controllers/users/provisionFirstWorkspace";

export const runtime = "nodejs";

const requiredText = z.string().trim().min(1);

function discardClientUserId(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body).filter(([key]) => key !== "userId"));
}

const onboardingStep1Schema = z.preprocess(
  discardClientUserId,
  z.strictObject({
    teamTitle: requiredText,
    companySize: requiredText,
    companyRole: requiredText,
  }),
);

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const parsed = onboardingStep1Schema.safeParse(await request.json().catch((error: unknown) => {
      console.warn("[users/completeOnboardingStep1] Could not parse request body", error instanceof Error ? error.name : "unknown");
      return null;
    }));
    if (!parsed.success) {
      return NextResponse.json({ message: "Bad request. missing or invalid info" }, { status: 400 });
    }
    const { teamTitle, companySize, companyRole } = parsed.data;

    const [user, ownedTeam] = await Promise.all([
      prisma.user.findUnique({
        relationLoadStrategy: "join",
        where: { id: session.userId },
        include: { UserSetting: { include: { user: true, favorites: true } } },
      }),
      prisma.team.findFirst({
        where: { googleAccount: { userId: session.userId } },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    if (!user) return NextResponse.json({ message: "User doesn't exist" }, { status: 404 });
    if (ownedTeam) return NextResponse.json({ response: { Project: null, Team: ownedTeam } });

    const response = await provisionFirstWorkspace(
      user,
      undefined,
      teamTitle,
      "MyBoard",
      companySize,
      companyRole,
      { createInitialBoard: false },
    );
    if (!response) return NextResponse.json({ message: "Onboarding step failed" }, { status: 500 });
    return NextResponse.json({ response });
  } catch (error) {
    console.error("completeOnboardingStep1 error:", error);
    return NextResponse.json({ message: "Onboarding step failed" }, { status: 500 });
  }
}

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
