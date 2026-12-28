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
import NoTrial from "./NoTrial";
import TrialPlan from "./TrialPlan";
import Success from "./SuccessPage";

export const metadata: Metadata = {
  title: "Trial Plan",
};

type OwnedTeam = NonNullable<Awaited<ReturnType<typeof findTeam>>>;

async function loadOwnedTrial(user: IUser, team: OwnedTeam) {
  try {
    const customerId = team.stripe_customer_id ||
      ((await createCustomerIfNull(user.email ?? "", team.id)) as OwnedStripeCustomerId | undefined);
    if (!customerId) return null;

    const hasSub = await hasSubscription(team.id);
    const manageLink = await generateCustomerPortalLink(customerId);
    if (!manageLink) return null;

    return {
      hasSub,
      manageLink,
      teamInfo: {
        teamTitle: team.title ?? "",
        teamId: team.id,
        totalSeats: team.totalSeats,
        stripe_customer_id: customerId,
        googleAccountId: team.googleAccountId,
      },
    };
  } catch (error) {
    console.error("trial-plan-confirmation: loading the trial failed", error);
    return null;
  }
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

  if (sessionId || success) {
    const checkoutCustomerId = sessionId ? await checkTrialSuccess(sessionId) : "";
    if (checkoutCustomerId && checkoutCustomerId === user.stripe_customer_id)
      return <Success />;
    return <>Something Went Wrong</>;
  }

  if (!user.stripe_customer_id) return <NoTrial />;
  const team = await findTeam(user);
  if (team === null) return <NoTrial />;

  const trial = team ? await loadOwnedTrial(user, team) : null;
  return trial ? <TrialPlan {...trial} /> : <>Something Went Wrong</>;
}
