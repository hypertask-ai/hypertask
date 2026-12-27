import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerCookieUser } from "@/lib/auth/serverUser";
import type { OwnedStripeCustomerId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { generateCustomerPortalLink } from "@/lib/subscription";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_7980_STRIPE_PORTAL_BILLING_FLAG } from "@/lib/flags/definitions/htpr-7980-stripe-portal-billing";
import { createConfiguredBillingPortalSession, getValidatedBillingPortalConfigurationId } from "@/lib/stripeBillingPortal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const billingPortalBodySchema = z.object({
  teamId: z.string().default(""),
  intent: z.string().optional(),
});

export async function GET() {
  const user = await getServerCookieUser();
  if (!user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  let available = false;
  if (await isFeatureEnabled(HTPR_7980_STRIPE_PORTAL_BILLING_FLAG, user.id)) {
    try {
      await getValidatedBillingPortalConfigurationId();
      available = true;
    } catch {
      available = false;
    }
  }
  return NextResponse.json({ available }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await getServerCookieUser();
  if (!user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = billingPortalBodySchema.safeParse(body);
  if (!parsed.success) {
    const missingTeamId = !body || typeof body !== "object" || !("teamId" in body) || typeof body.teamId !== "string";
    return NextResponse.json(
      { message: missingTeamId ? "teamId required" : "Invalid request" },
      { status: 400 },
    );
  }
  const teamId = parsed.data.teamId.trim();
  if (!teamId) {
    return NextResponse.json({ message: "teamId required" }, { status: 400 });
  }

  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: {
      googleAccount: { select: { userId: true } },
      googleAccountId: true,
      stripe_customer_id: true,
    },
  });

  if (!team) {
    return NextResponse.json({ message: "Team not found" }, { status: 404 });
  }

  const isOwner =
    team.googleAccount.userId === user.id ||
    Boolean(user.accountId && user.accountId === team.googleAccountId);
  if (!isOwner) {
    return NextResponse.json(
      { message: "Only the team owner can update billing" },
      { status: 403 }
    );
  }

  if (!team.stripe_customer_id) {
    return NextResponse.json({ message: "No billing account" }, { status: 400 });
  }

  if (parsed.data.intent === "settings-billing-portal") {
    if (!(await isFeatureEnabled(HTPR_7980_STRIPE_PORTAL_BILLING_FLAG, user.id))) {
      return NextResponse.json({ message: "Billing portal is not available" }, { status: 403 });
    }
    try {
      const session = await createConfiguredBillingPortalSession(team.stripe_customer_id);
      return NextResponse.json({ url: session.url });
    } catch {
      return NextResponse.json(
        { message: "Billing portal configuration is unavailable" },
        { status: 503 },
      );
    }
  }

  const url = await generateCustomerPortalLink(team.stripe_customer_id as OwnedStripeCustomerId);
  if (!url) {
    return NextResponse.json(
      { message: "Could not open billing portal" },
      { status: 500 }
    );
  }

  return NextResponse.json({ url });
}
