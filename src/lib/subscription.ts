import type { OwnedStripeCustomerId, TeamId, UserId } from "@/lib/ids";
import Stripe from "stripe";
import prisma from "@/lib/prisma";
import { VISIBLE_ROW_STATUS } from "@/lib/db/softDeleteReads";
import { IUser } from "@/models/model";
import {
  defaultStripeAmountMonth,
  defaultStripeAmountYear,
  isSubscriptionActive,
} from "./constants/constants";
import { allMonthlyPrices, allYearlyPrices } from "./subscriptionPlans";
import { planKindFromStripePriceId } from "./planFromStripePriceId";
import { stripeCustomerName } from "@/lib/stripeCustomerName";
import { withTeamSeatBillingLock } from "@/lib/seatBillingLock";
import {
  HTPR_11122_PAST_DUE_PLAN_CONTINUITY_FLAG,
  HTPR_9926_PLAN_STATE_GUARDS_FLAG,
  isFeatureEnabled,
} from "@/lib/flags";
import { subscriptionStatusGrantsAccess } from "@/lib/subscriptionAccess";
import { logPersonal, recordId } from "@/utils/controllers/logs/quietPersonalLog";

export const stripe = new Stripe(String(process.env.STRIPE_SECRET_KEY), {
  apiVersion: "2023-08-16" as typeof Stripe.API_VERSION,
  maxNetworkRetries: 10,
  httpClient: Stripe.createFetchHttpClient(),
});

export type UpcomingInvoice = Stripe.Invoice;

export type PinnedApiVersionSubscription = Stripe.Response<Stripe.Subscription> & {
  current_period_start: number;
  current_period_end: number;
};

type InvoiceWithLegacyPaymentIntent = Stripe.Invoice & {
  payment_intent?: string | Stripe.PaymentIntent | null;
};

export interface InvoiceWithCardDetails {
  invoice: InvoiceWithLegacyPaymentIntent;
  cardDetails?: Stripe.Response<Stripe.PaymentMethod>;
}

export async function getUpcomingInvoice(
  customerId: string
): Promise<Stripe.Response<UpcomingInvoice> | null> {
  try {
    const upcomingInvoice = (await stripe.rawRequest(
      "GET",
      `/v1/invoices/upcoming?customer=${encodeURIComponent(customerId)}`
    )) as Stripe.Response<UpcomingInvoice>;
    await logPersonal(null, "upcoming invoice", { invoiceId: recordId(upcomingInvoice?.id), customerId: recordId(upcomingInvoice?.customer), outcome: "retrieved", }, upcomingInvoice);
    return upcomingInvoice;
  } catch (error) {
    return null;
  }
}

export async function getCustomer(
  customerId: string
): Promise<Stripe.Response<Stripe.Customer | any>> {
  const customer = await stripe.customers.retrieve(customerId);
  return customer;
}

export async function getInvoices(
  customerId: string
): Promise<InvoiceWithCardDetails[]> {
  try {
    const invoices = await stripe.invoices.list({
      customer: customerId,
    });

    const invoicesWithCardDetails: InvoiceWithCardDetails[] = [];

    for (const invoice of invoices.data) {
      if (invoice.amount_paid > 0) {
        const invoiceWithLegacyPaymentIntent = invoice as InvoiceWithLegacyPaymentIntent;
        const invoiceWithCardDetails: InvoiceWithCardDetails = {
          invoice: invoiceWithLegacyPaymentIntent,
        };

        if (invoiceWithLegacyPaymentIntent.payment_intent) {
          const paymentIntent = await stripe.paymentIntents.retrieve(
            invoiceWithLegacyPaymentIntent.payment_intent as string
          );

          if (paymentIntent.payment_method) {
            const paymentMethod = await stripe.customers.retrievePaymentMethod(
              customerId,
              paymentIntent.payment_method as string
            );
            const cardDetails = paymentMethod;

            invoiceWithCardDetails.cardDetails = cardDetails;
          }
        }

        invoicesWithCardDetails.push(invoiceWithCardDetails);
      }
    }

    return invoicesWithCardDetails;
  } catch (error) {
    console.error("Error retrieving invoices:", error);
    throw error;
  }
}

export type HasSubscriptionDeps = { prisma: typeof prisma; stripe: typeof stripe; withTeamSeatBillingLock: typeof withTeamSeatBillingLock };

const hasSubscriptionDeps: HasSubscriptionDeps = { prisma, stripe, withTeamSeatBillingLock };

const freeSubscriptionState = () => ({ monthly: false, yearly: false, activeStorePlan: "Free" as const, activeBillingInterval: null });

const activeStripeSubscription = async (stripeClient: HasSubscriptionDeps["stripe"], customerId: string, ownerUserId: UserId | number) => {
  const subscriptions = await stripeClient.subscriptions.list({ customer: customerId, status: "all" });
  const active = subscriptions.data.find((sub) => isSubscriptionActive(sub.status));
  const pastDue = active ? undefined : subscriptions.data.find((sub) => subscriptionStatusGrantsAccess(sub.status));
  if (!pastDue) return active;
  return (await isFeatureEnabled(HTPR_11122_PAST_DUE_PLAN_CONTINUITY_FLAG, ownerUserId)) ? pastDue : undefined;
};

const hasStorePrice = (subscription: Stripe.Subscription | undefined) =>
  !!subscription?.items.data.some(
    (item) =>
      allMonthlyPrices.includes(item.price.id) ||
      allYearlyPrices.includes(item.price.id)
  );

export async function hasSubscription(teamId: any, deps: HasSubscriptionDeps = hasSubscriptionDeps) {
  const team = teamId
    ? await deps.prisma.team.findFirst({
        where: { id: teamId },
        select: {
          id: true,
          stripe_customer_id: true,
          activeSubscriptionPlanId: true,
          googleAccount: { select: { userId: true } },
          subscriptionPlan: { where: { subscriptionStatus: { not: "Expired" } }, select: { id: true } },
        },
      })
    : null;
  const customerId = team?.stripe_customer_id;
  const ownerUserId = team?.googleAccount?.userId ?? 0;
  const guardEnabled = await isFeatureEnabled(HTPR_9926_PLAN_STATE_GUARDS_FLAG, ownerUserId);
  if (!team || !customerId) return freeSubscriptionState();

  let activeSubscription = await activeStripeSubscription(deps.stripe, customerId, ownerUserId);

  if (!guardEnabled && !hasStorePrice(activeSubscription)) {
    await deps.prisma.subscriptionPlan.updateMany({
      where: { teamId: team.id, subscriptionStatus: { not: "Expired" } },
      data: { subscriptionStatus: "Expired" },
    });
    await deps.prisma.team.update({
      where: { id: team.id },
      data: { activeSubscriptionPlanId: null, activeSubscriptionPlanItemId: null },
    });
    return freeSubscriptionState();
  }

  if (!activeSubscription) {
    if (team.activeSubscriptionPlanId || team.subscriptionPlan.length > 0)
      activeSubscription = await expireTeamWithoutStripeSubscription(team.id, customerId, ownerUserId, deps) as Stripe.Subscription | undefined;
    if (!activeSubscription) return freeSubscriptionState();
  }

  const monthlySubscription = activeSubscription.items.data.find((item) =>
    allMonthlyPrices.includes(item.price.id)
  );
  const yearlySubscription = activeSubscription.items.data.find((item) =>
    allYearlyPrices.includes(item.price.id)
  );
  const activeLine =
    monthlySubscription ??
    yearlySubscription ??
    activeSubscription.items.data[0];
  const { storePlanId: activeStorePlan, billingInterval: activeBillingInterval } =
    planKindFromStripePriceId(activeLine?.price.id);

  return {
    monthly: !!monthlySubscription,
    yearly: !!yearlySubscription,
    activeStorePlan,
    activeBillingInterval,
  };
}

export async function generateCustomerPortalLink(customerId: OwnedStripeCustomerId) {
  try {
    const portalSession = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: process.env.STRIPE_BILLING_PORTAL_LINK,
    });
    console.log(
      "🚀 ~ file: subscription.ts:54 ~ generateCustomerPortalLink ~ portalSession:",
      portalSession
    );

    return portalSession.url;
  } catch (error) {
    console.log(error);
    return undefined;
  }
}

export async function checkSubscriptionPlan(sessionId: string) {
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    console.log("🚀 ~ checkSubscriptionPlan ~ session:", session.subscription);
    if (session.subscription && typeof session.subscription === 'string') {
      const subscription = await stripe.subscriptions.retrieve(
        session.subscription
      );
      await logPersonal(null, "checkSubscriptionPlan", { sessionId, subscriptionId: recordId(session.subscription), outcome: "retrieved", }, session);
      return subscription;
    }
    return undefined
  } catch (error: any) {
    console.log("🚀 ~ checkSubscriptionPlan ~ error:", error);
    return undefined;
  }
}

export async function checkTrialSuccess(sessionId: string) {
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    await logPersonal(null, "checkTrialSuccess session", { sessionId: recordId(session?.id), customerId: recordId(session?.customer), outcome: "retrieved", }, session);
    const customer = (await stripe.customers.retrieve(
      session?.customer as string
    )) as Stripe.Customer;

    await logPersonal(null, "checkTrialSuccess customer", { customerId: recordId(customer?.id), outcome: "retrieved", }, customer);
    return customer.id;
  } catch (error: any) {
    console.log("🚀 ~ checkTrialSuccess ~ error:", error);
    return "";
  }
}

export async function findTeam(user: IUser) {
  try {
    if (user) {
      const team = await prisma.team.findFirst({
        where: {
          googleAccount: {
            userId: user.id,
          },
        },
        include: {
          projects: { where: { status: VISIBLE_ROW_STATUS } },
          members: true,
          googleAccount: true,
          team_activity: true,
        },
      });
      console.log("🚀 ~ findTeam ~ team:", team);
      return team as (typeof team & { stripe_customer_id: OwnedStripeCustomerId | null }) | null;
    }
    return undefined;
  } catch (error: any) {
    console.log("🚀 ~ findTeam ~ error:", error);
    return undefined;
  }
}

export async function createCustomerIfNull(
  _userEmail: string,
  teamId: TeamId | string
): Promise<string | undefined> {
  if (!teamId) return undefined;

  const team = await prisma.team.findFirst({
    where: { id: teamId },
    select: { id: true, title: true, stripe_customer_id: true },
  });
  if (!team) {
    throw new Error(`createCustomerIfNull: team ${teamId} not found`);
  }
  if (team.stripe_customer_id) return team.stripe_customer_id;

  const customer = await stripe.customers.create(
    { name: stripeCustomerName(team.title), metadata: { teamId: team.id } },
    {
      idempotencyKey: `hypertask-team:${teamId}:stripe-customer`,
      maxNetworkRetries: 10,
    }
  );
  const claimed = await prisma.team.updateMany({
    where: { id: teamId, stripe_customer_id: null },
    data: { stripe_customer_id: customer.id },
  });
  if (claimed.count === 0) {
    const winner = await prisma.team.findFirst({
      where: { id: teamId },
      select: { stripe_customer_id: true },
    });
    return winner?.stripe_customer_id ?? undefined;
  }

  return customer.id;
}

export async function createInvoiceAndPay(
  customerId: string,
  interval: "year" | "month",
  currentPlanStatus: string | undefined,
  remainingTime?: number
) {
  const productId = String(process.env.NEXT_PUBLIC_STRIPE_PRODUCT_ID);

  if (currentPlanStatus === "active" || currentPlanStatus === "Paid") {
    const invoice = await stripe.invoices.create({
      customer: customerId,
      collection_method: "charge_automatically",
      description: `Billed for ${interval}ly subscription`,
    });
    await logPersonal(null, "createInvoiceAndPay invoice", { invoiceId: recordId(invoice?.id), customerId: recordId(invoice?.customer), outcome: "created", }, invoice);

    const amountToCharge =
      interval === "month"
        ? defaultStripeAmountMonth
        : remainingTime && remainingTime * defaultStripeAmountYear;
    console.log("🚀 ~ createInvoiceAndPay ~ amountToCharge:", amountToCharge);

    await stripe.invoiceItems.create({
      customer: customerId,
      price_data: {
        currency: "usd",
        product: productId,
        unit_amount: amountToCharge,
      },
      invoice: invoice.id,
    });

    const paymentMethods = await stripe.customers.listPaymentMethods(
      customerId
    );
    console.log(
      "🚀 ~ file: subscription.ts:178 ~ createInvoiceAndPay ~ paymentMethods:",
      paymentMethods
    );
    if (paymentMethods.data.length === 0) {
      return "Error";
    }

    const payment = await stripe.invoices.pay(invoice.id, {
      payment_method: paymentMethods.data[0].id,
    });
    await logPersonal(null, "createInvoiceAndPay payment", { paymentId: recordId(payment?.id), outcome: recordId(payment?.status) ?? "unknown", }, payment);
    if (payment.status === "paid") {
      return "SEATED";
    }
  } else if (currentPlanStatus === "trialing") {
    return "SEATED";
  }

  return "Error";
}

const expireTeamWithoutStripeSubscription = (teamId: TeamId | string, customerId: string, ownerUserId: UserId | number, deps: HasSubscriptionDeps) =>
  deps.withTeamSeatBillingLock(teamId, async (assertHeld): Promise<Stripe.Subscription | void> => {
    assertHeld();
    const team = await deps.prisma.team.findFirst({ where: { id: teamId }, select: { stripe_customer_id: true } });
    if (team?.stripe_customer_id !== customerId) return;

    assertHeld();
    const liveSubscription = await activeStripeSubscription(deps.stripe, customerId, ownerUserId);
    if (liveSubscription) return liveSubscription;

    assertHeld();
    await deps.prisma.$transaction(async (tx) => {
      await tx.subscriptionPlan.updateMany({
        where: { teamId, subscriptionStatus: { not: "Expired" } },
        data: { subscriptionStatus: "Expired" },
      });
      await tx.team.updateMany({
        where: { id: teamId, stripe_customer_id: customerId },
        data: {
          activeSubscriptionPlanId: null,
          activeSubscriptionPlanItemId: null,
        },
      });
    });
  });
