import type { Prisma, SubscriptionPlanStatus } from "@prisma/client";

import { clearStoredSubscriptionEntitlement } from "@/lib/clearStoredSubscriptionEntitlement";
import { HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG, isFeatureEnabled } from "@/lib/flags";
import { completePendingStripeCancellation } from "@/lib/pendingStripeSubscriptionCancellation";
import prisma from "@/lib/prisma";
import { withTeamSeatBillingLock } from "@/lib/seatBillingLock";
import type { PinnedApiVersionSubscription } from "@/lib/subscription";
import { subscriptionStatusGrantsAccess } from "@/lib/subscriptionAccess";
import { ISubscriptionPlan } from "@/models/model";
import { convertTimestampToDate } from "@/utils/helperFunctions/helperFunctions";
import {
  ACCESS_REVOKING_SUBSCRIPTION_STATUSES,
  shouldClearTeamSubscriptionEntitlement,
} from "./subscriptionEntitlement";

const accessRevokingPlanStatuses = [
  ...ACCESS_REVOKING_SUBSCRIPTION_STATUSES,
] as SubscriptionPlanStatus[];

class SupersededSubscriptionUpdateError extends Error {}

const falseWhenSuperseded = (error: unknown) => {
  if (error instanceof SupersededSubscriptionUpdateError) return false;
  throw error;
};

const teamForCustomer = (customerId: string, teamId: string) =>
  prisma.team.findFirst({
    where: {
      id: teamId,
      stripe_customer_id: customerId,
    },
    include: {
      projects: {
        select: { id: true },
      },
      subscriptionPlan: true,
      members: true,
      googleAccount: true,
    },
  });

export const applySubscriptionUpdatedWithTeamLockHeld = async (
  subscription: PinnedApiVersionSubscription,
  plan: Pick<ISubscriptionPlan, "id" | "product" | "interval"> | undefined,
  teamId: string,
  assertHeld: () => void,
) => {
  assertHeld();
  const teamToPayFor = await teamForCustomer(
    subscription.customer as string,
    teamId,
  );

  if (!teamToPayFor) return;

  for (const candidate of teamToPayFor.subscriptionPlan) {
    await completePendingStripeCancellation(candidate, assertHeld);
  }

  const storedPlan = teamToPayFor.subscriptionPlan.find(
    (candidate) => candidate.subscriptionId === subscription.id,
  );
  if (!storedPlan) {
    console.warn(
      `Ignoring update for unknown Stripe subscription ${subscription.id}`,
    );
    return;
  }

  const recordsTrialHistory =
    subscription.status === "trialing" ||
    typeof subscription.trial_start === "number" ||
    typeof subscription.trial_end === "number";

  if (recordsTrialHistory) {
    assertHeld();
    await prisma.team_Activity.updateMany({
      where: { teamId: teamToPayFor.id },
      data: { hasCompletedTrial: true },
    });
  }

  if (shouldClearTeamSubscriptionEntitlement(subscription.status)) {
    assertHeld();
    await clearStoredSubscriptionEntitlement(
      teamToPayFor.id,
      subscription.id,
      subscription.status,
    );
    return;
  }

  if (!plan) {
    throw new Error("Stripe subscription update is missing its plan");
  }

  const subscriptionItem = subscription.items.data[0];
  if (!subscriptionItem) {
    throw new Error("Stripe subscription update has no subscription item");
  }

  assertHeld();
  const guardEnabled = await isFeatureEnabled(
    HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG,
    teamToPayFor.googleAccount.userId,
  );

  assertHeld();
  const grantsAccess = subscriptionStatusGrantsAccess(subscription.status);
  const activate = async (tx: Prisma.TransactionClient) => {
    const updatedPlan = await tx.subscriptionPlan.updateMany({
      where: {
        subscriptionId: subscription.id,
        subscriptionStatus: { notIn: accessRevokingPlanStatuses },
      },
      data: {
        subscriptionStatus: subscription.status as SubscriptionPlanStatus,
        ownerId: teamToPayFor.googleAccountId,
        projectIds: teamToPayFor.projects.map((item) => item.id),
        teamId: teamToPayFor.id,
        productId: plan.product,
        priceId: plan.id,
        subscriptionId: subscription.id,
        subscriptionItemId: subscriptionItem.id,
        totalSeats: teamToPayFor.totalSeats,
        interval: plan.interval,
        subscriptionStaretdAt: convertTimestampToDate(
          subscription.current_period_start,
        ),
        subscriptionEndsAt: convertTimestampToDate(
          subscription.current_period_end,
        ),
        nextIntervalAt: convertTimestampToDate(subscription.current_period_end),
        subscriptionObject: subscription as unknown as Prisma.InputJsonValue,
      },
    });

    if (updatedPlan.count === 0) return false;

    const updatedTeam = await tx.team.updateMany({
      where: {
        id: teamToPayFor.id,
        OR: [
          { activeSubscriptionPlanId: null },
          { activeSubscriptionPlanId: subscription.id },
        ],
      },
      data: {
        activeSubscriptionPlanId: subscription.id,
        activeSubscriptionPlanItemId: subscriptionItem.id,
      },
    });

    if (updatedTeam.count === 0) {
      if (grantsAccess && guardEnabled) throw new SupersededSubscriptionUpdateError();
      return false;
    }

    return grantsAccess;
  };
  const activated = guardEnabled ? await prisma.$transaction(activate).catch(falseWhenSuperseded) : await activate(prisma);

  if (!activated) return;

  const userIds = Array.from(
    new Set([
      teamToPayFor.googleAccount.userId,
      ...teamToPayFor.members.map((member) => member.userId),
    ]),
  );
  assertHeld();
  await prisma.userSetting.updateMany({
    where: { userId: { in: userIds } },
    data: { trialStatus: true },
  });
};

const onSubscriptionUpdated = async (
  subscription: PinnedApiVersionSubscription,
  plan?: Pick<ISubscriptionPlan, "id" | "product" | "interval">,
) => {
  const discoveredTeam = await prisma.team.findFirst({
    where: {
      stripe_customer_id: subscription.customer as string,
    },
    select: { id: true },
  });
  if (!discoveredTeam) return;

  await withTeamSeatBillingLock(discoveredTeam.id, (assertHeld) =>
    applySubscriptionUpdatedWithTeamLockHeld(
      subscription,
      plan,
      discoveredTeam.id,
      assertHeld,
    ),
  );
};

export default onSubscriptionUpdated;
