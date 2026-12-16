import type Stripe from "stripe";
import { NextApiRequest, NextApiResponse } from "next";
import { clearStoredSubscriptionEntitlement } from "@/lib/clearStoredSubscriptionEntitlement";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { HTPR_10374_CANCEL_ALL_PLANS_FLAG, isFeatureEnabled } from "@/lib/flags";
import prisma from "@/lib/prisma";
import { SeatBillingLockLostError, withTeamSeatBillingLock } from "@/lib/seatBillingLock";
import { stripe } from "@/lib/subscription";
import { subscriptionStatusGrantsAccess } from "@/lib/subscriptionAccess";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";

const CANCELABLE_STATUSES = ["active", "trialing", "past_due"] as const satisfies readonly Stripe.Subscription.Status[];
const CANCELABLE_SET = new Set<string>(CANCELABLE_STATUSES);

const customerOf = (sub: Pick<Stripe.Subscription, "customer">) =>
  typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null;

function isMissingResource(error: unknown): boolean {
  const candidate = error as { code?: unknown; raw?: { code?: unknown } } | null;
  return !!candidate && typeof candidate === "object" && (candidate.code === "resource_missing" || candidate.raw?.code === "resource_missing");
}

function isAlreadyCanceled(error: unknown): boolean {
  if (isMissingResource(error)) return true;
  const { type, rawType, message } = (error ?? {}) as { type?: unknown; rawType?: unknown; message?: unknown };
  const invalid = type === "StripeInvalidRequestError" || type === "invalid_request_error" || rawType === "invalid_request_error";
  return invalid && typeof message === "string" && /(?:already\s+(?:been\s+)?canceled|no such subscription|cannot\s+(?:be\s+)?cancel)/i.test(message);
}

const isLockContention = (error: unknown) =>
  error instanceof SeatBillingLockLostError ||
  (error instanceof Error && error.message === "Another seat-billing update is still in progress");

async function listCancelableIds(customerId: string, assertHeld: () => void) {
  const ids = new Set<string>();
  for (const status of CANCELABLE_STATUSES) {
    let startingAfter: string | undefined;
    do {
      assertHeld();
      const page = await stripe.subscriptions.list({
        customer: customerId, status, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const sub of page.data) {
        if (customerOf(sub) === customerId && CANCELABLE_SET.has(sub.status)) ids.add(sub.id);
      }
      if (!page.has_more) break;
      const last = page.data[page.data.length - 1];
      if (!last) throw new Error("Stripe returned an empty subscription page with more results");
      startingAfter = last.id;
    } while (startingAfter);
  }
  return ids;
}

async function handleLegacyCancelSubscription(stripeCustomerId: string, res: NextApiResponse) {
  try {
    for (const price of [process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID, process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID]) {
      const listed = await stripe.subscriptions.list({ customer: stripeCustomerId, price, status: "active" });
      for (const sub of listed.data) await stripe.subscriptions.cancel(sub.id);
    }
    return res.status(200).json({ message: "Success" });
  } catch {
    console.error("[stripe/cancelSubscription] request failed");
    return res.status(500).end();
  }
}

export default async function checkoutsSessionHandler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method && req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });

  const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
  if (!session) return res.status(401).json({ message: "Unauthorized" });

  const rawCustomerId = req.body && typeof req.body === "object" ? (req.body as { stripe_customer_id?: unknown }).stripe_customer_id : undefined;
  const stripeCustomerId = typeof rawCustomerId === "string" ? rawCustomerId.trim() : "";
  if (!stripeCustomerId) return res.status(403).json({ message: "Forbidden" });

  const team = await prisma.team.findFirst({
    where: { stripe_customer_id: stripeCustomerId, googleAccount: { userId: session.userId } },
    select: { id: true },
  });
  if (!team) return res.status(403).json({ message: "Forbidden" });

  await logPersonal(session.userId, "cancelSubscription", { userId: session.userId, teamId: team.id, outcome: "received" }, req.body);

  const cancelAllPlansEnabled = await isFeatureEnabled(HTPR_10374_CANCEL_ALL_PLANS_FLAG, session.userId);
  if (!cancelAllPlansEnabled) {
    return handleLegacyCancelSubscription(stripeCustomerId, res);
  }

  try {
    const result = await withTeamSeatBillingLock(team.id, async (assertHeld) => {
      assertHeld();
      const lockedTeam = await prisma.team.findFirst({
        where: { id: team.id, stripe_customer_id: stripeCustomerId, googleAccount: { userId: session.userId } },
        select: {
          id: true, stripe_customer_id: true, activeSubscriptionPlanId: true,
          subscriptionPlan: { select: { subscriptionId: true, subscriptionStatus: true } },
        },
      });
      if (!lockedTeam?.stripe_customer_id) return { status: 403 as const, body: { message: "Forbidden" } };

      const cancelableIds = await listCancelableIds(lockedTeam.stripe_customer_id, assertHeld);
      const trackedIds = new Set<string>(lockedTeam.activeSubscriptionPlanId ? [lockedTeam.activeSubscriptionPlanId] : []);
      for (const plan of lockedTeam.subscriptionPlan) {
        if (plan.subscriptionId && subscriptionStatusGrantsAccess(plan.subscriptionStatus)) trackedIds.add(plan.subscriptionId);
      }
      for (const subscriptionId of trackedIds) {
        if (cancelableIds.has(subscriptionId)) continue;
        assertHeld();
        try {
          const sub = await stripe.subscriptions.retrieve(subscriptionId);
          if (customerOf(sub) === lockedTeam.stripe_customer_id && CANCELABLE_SET.has(sub.status)) cancelableIds.add(sub.id);
        } catch (error) {
          if (!isMissingResource(error)) throw error;
        }
      }
      if (cancelableIds.size === 0) return { status: 404 as const, body: { message: "No active paid plan or trial found to cancel" } };

      const canceledSubscriptionIds: string[] = [];
      for (const subscriptionId of cancelableIds) {
        assertHeld();
        let canceled = false;
        try {
          canceled = (await stripe.subscriptions.cancel(subscriptionId)).status === "canceled";
        } catch (error) {
          if (!isAlreadyCanceled(error)) throw error;
          canceled = true;
        }
        if (!canceled) throw new Error(`Stripe subscription ${subscriptionId} did not transition to canceled`);
        assertHeld();
        await clearStoredSubscriptionEntitlement(lockedTeam.id, subscriptionId, "canceled");
        canceledSubscriptionIds.push(subscriptionId);
      }
      return { status: 200 as const, body: { message: "Success", canceledSubscriptionIds } };
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    if (isLockContention(error)) return res.status(409).json({ message: "Another billing update is in progress. Please try again." });
    console.error("[stripe/cancelSubscription] request failed");
    return res.status(500).end();
  }
}
