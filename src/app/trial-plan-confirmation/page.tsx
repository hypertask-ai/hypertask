import { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import {
  checkTrialSuccess,
  createCustomerIfNull,
  findTeam,
  generateCustomerPortalLink,
  hasSubscription,
} from "@/lib/subscription";
import type { OwnedStripeCustomerId } from "@/lib/ids";
import type { IUser } from "@/models/model";
import TrialPlan from "./TrialPlan";
import Success from "./SuccessPage";

export const metadata: Metadata = {
  title: "Trial Plan",
};

async function findOwnedTeamWithCustomer(user: IUser) {
  const team = await findTeam(user);
  if (!team || team.stripe_customer_id) return team;

  try {
    const customerId = await createCustomerIfNull(user.email ?? "", team.id);
    return customerId ? { ...team, stripe_customer_id: customerId as OwnedStripeCustomerId } : team;
  } catch (error) {
    console.error("trial-plan-confirmation: customer provisioning failed", error);
    return team;
  }
}

async function loadOwnedTrial(user: IUser) {
  const team = await findOwnedTeamWithCustomer(user);
  if (!team?.stripe_customer_id) return null;

  const hasSub = await hasSubscription(team.id);
  const manageLink = await generateCustomerPortalLink(team.stripe_customer_id);
  if (!manageLink) return null;

  return {
    hasSub,
    manageLink,
    teamInfo: {
      teamTitle: team.title ?? "",
      teamId: team.id,
      totalSeats: team.totalSeats,
      stripe_customer_id: team.stripe_customer_id,
      googleAccountId: team.googleAccountId,
    },
  };
}

export default async function Page(
  props: {
    searchParams: Promise<{
      session_id?: string;
      success?: string;
    }>;
  }
) {
  const { session_id: sessionId, success } = await props.searchParams;
  const user = await requireServerCookieUser();
  const trial = await loadOwnedTrial(user);

  if (trial && user.stripe_customer_id && !sessionId && !success)
    return <TrialPlan {...trial} />;

  const checkoutCustomerId = sessionId ? await checkTrialSuccess(sessionId) : "";
  if (checkoutCustomerId && checkoutCustomerId === user.stripe_customer_id)
    return <Success />;
  return <>Something Went Wrong</>;
}
