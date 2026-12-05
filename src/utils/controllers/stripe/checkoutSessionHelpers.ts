import type Stripe from "stripe";
import {
  effectiveTrialDays,
  type CheckoutAttemptDesired,
  type CheckoutMode,
} from "@/utils/controllers/stripe/checkoutReservation";

export function validConfiguredPriceId(
  priceId: string | undefined,
): priceId is string {
  return Boolean(priceId && priceId !== "undefined" && priceId !== "null");
}

export function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function checkoutMode(value: unknown): CheckoutMode | null {
  return value === "Trial" || value === "Normal" ? value : null;
}

export function configuredAppOrigin(): string | null {
  const configuredBaseUrl =
    process.env.NEXT_PUBLIC_BASEURL || process.env.NEXT_PUBLIC_APP_URL;
  if (!configuredBaseUrl) return null;

  try {
    return new URL(configuredBaseUrl).origin;
  } catch {
    return null;
  }
}

export function isAllowedCheckoutReturnUrl(value: string, appOrigin: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.origin === appOrigin && ["http:", "https:"].includes(url.protocol)
    );
  } catch {
    return false;
  }
}

export function hasHistoricalTrial(subscriptions: Stripe.Subscription[]): boolean {
  return subscriptions.some(
    (subscription) =>
      subscription.status === "trialing" ||
      typeof subscription.trial_start === "number" ||
      typeof subscription.trial_end === "number",
  );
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
