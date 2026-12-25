import type { CreateCheckoutParams } from "@/models/model";
import type Stripe from "stripe";
import {
  effectiveTrialDays,
  type CheckoutAttempt,
  type CheckoutAttemptDesired,
} from "@/utils/controllers/stripe/checkoutReservation";

export async function listAllCustomerSubscriptions(
  stripe: Stripe,
  customerId: string,
): Promise<Stripe.Subscription[]> {
  const subscriptions: Stripe.Subscription[] = [];
  let startingAfter: string | undefined;

  do {
    const page = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    subscriptions.push(...page.data);

    if (!page.has_more) break;
    const lastSubscription = page.data[page.data.length - 1];
    if (!lastSubscription) {
      throw new Error(
        "Stripe returned an empty subscription page with more results",
      );
    }
    startingAfter = lastSubscription.id;
  } while (startingAfter);

  return subscriptions;
}

export function hasHistoricalTrial(subscriptions: Stripe.Subscription[]): boolean {
  return subscriptions.some(
    (subscription) =>
      subscription.status === "trialing" ||
      typeof subscription.trial_start === "number" ||
      typeof subscription.trial_end === "number",
  );
}

export async function listTeamCheckoutSessions(
  stripe: Stripe,
  customerId: string,
  teamId: string,
): Promise<Stripe.Checkout.Session[]> {
  const sessions: Stripe.Checkout.Session[] = [];
  let startingAfter: string | undefined;

  do {
    const page = await stripe.checkout.sessions.list({
      customer: customerId,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    sessions.push(
      ...page.data.filter((session) => session.metadata?.teamId === teamId),
    );

    if (!page.has_more) break;
    const lastSession = page.data[page.data.length - 1];
    if (!lastSession) {
      throw new Error(
        "Stripe returned an empty checkout page with more results",
      );
    }
    startingAfter = lastSession.id;
  } while (startingAfter);

  return sessions;
}

export async function expireCheckoutSessions(
  stripe: Stripe,
  sessions: Stripe.Checkout.Session[],
  assertHeld: () => void,
): Promise<void> {
  for (const session of sessions) {
    assertHeld();
    await stripe.checkout.sessions.expire(session.id);
  }
}

export function sessionBillingMatchesDesired(
  session: Stripe.Checkout.Session,
  desired: CheckoutAttemptDesired,
): boolean {
  const sessionCustomerId =
    typeof session.customer === "string"
      ? session.customer
      : session.customer?.id;
  return (
    sessionCustomerId === desired.customerId &&
    session.metadata?.teamId === desired.teamId &&
    session.metadata?.googleAccountId === desired.googleAccountId &&
    session.metadata?.priceId === desired.priceId &&
    session.metadata?.checkoutMode === desired.checkoutMode &&
    Number(session.metadata?.trialDays ?? (desired.checkoutMode === "Trial" ? 14 : 0)) === effectiveTrialDays(desired) &&
    session.metadata?.checkoutQuantity === String(desired.quantity)
  );
}

export function sessionMatchesDesired(
  session: Stripe.Checkout.Session,
  desired: CheckoutAttemptDesired,
): boolean {
  return (
    Boolean(session.url) &&
    session.success_url === desired.returnUrl &&
    session.cancel_url === desired.cancelUrl &&
    (session.metadata?.checkoutIntent || undefined) === desired.checkoutIntent &&
    sessionBillingMatchesDesired(session, desired)
  );
}

export function checkoutSubscriptionId(
  session: Stripe.Checkout.Session,
): string | undefined {
  if (typeof session.subscription === "string") return session.subscription;
  return session.subscription?.id;
}

export function isDefinitiveStripeFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { statusCode?: unknown; type?: unknown };
  const statusCode =
    typeof candidate.statusCode === "number" ? candidate.statusCode : null;
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    return statusCode !== 409 && statusCode !== 429;
  }
  return (
    candidate.type === "StripeInvalidRequestError" ||
    candidate.type === "StripeAuthenticationError" ||
    candidate.type === "StripePermissionError" ||
    candidate.type === "StripeCardError"
  );
}

export async function reconcileAttemptSession(
  stripe: Stripe,
  attempt: CheckoutAttempt,
  openSessions: Stripe.Checkout.Session[],
): Promise<Stripe.Checkout.Session | null> {
  if (attempt.sessionId) {
    return stripe.checkout.sessions.retrieve(attempt.sessionId);
  }
  return (
    openSessions.find(
      (session) => session.metadata?.checkoutAttemptId === attempt.attemptId,
    ) ?? null
  );
}

export function checkoutParams(
  attempt: CheckoutAttempt,
  teamTitle: string,
): CreateCheckoutParams {
  const { desired } = attempt;
  return {
    teamTitle,
    ...(desired.trialDays !== undefined ? { trialDays: desired.trialDays } : {}),
    ...(desired.checkoutIntent ? { checkoutIntent: desired.checkoutIntent } : {}),
    googleAccountId: desired.googleAccountId,
    returnUrl: desired.returnUrl,
    priceId: desired.priceId,
    stripe_customer_id: desired.customerId,
    quantity: desired.quantity,
    teamId: desired.teamId,
    mode: desired.checkoutMode,
    cancelUrl: desired.cancelUrl,
    metadata: {
      teamId: desired.teamId,
      googleAccountId: desired.googleAccountId,
      stripe_customer_id: desired.customerId,
      priceId: desired.priceId,
      checkoutMode: desired.checkoutMode,
      checkoutQuantity: String(desired.quantity),
      checkoutAttemptId: attempt.attemptId,
      ...(desired.trialDays !== undefined ? { trialDays: String(desired.trialDays) } : {}),
      ...(desired.checkoutIntent ? { checkoutIntent: desired.checkoutIntent } : {}),
    },
  };
}
