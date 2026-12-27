import "server-only";
import prisma from "@/lib/prisma";
import { FEATURE_FLAG_QA_USER_ID } from "@/lib/flags";
import { accountCategory, isSyntheticAccount } from "./accountCategory";
import { recordServerCapture, scheduleAnalytics } from "./signupAnalytics";
import type { UserId } from "@/lib/ids";

export type ActivationEvent =
  | "board_created"
  | "agent_connected"
  | "agent_task_completed"
  | "teammate_invited"
  | "invite_accepted"
  | "lifecycle_email_sent";

export async function isActivationEligible(userId: UserId | number): Promise<boolean> {
  if (!Number.isSafeInteger(userId) || userId <= 0 || userId === FEATURE_FLAG_QA_USER_ID) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { uid: true, email: true },
  });
  {
    if (!user) return false;
    return !isSyntheticAccount(accountCategory({ ...user, id: userId }));
  }
}

export async function trackActivation(
  userId: UserId | number,
  event: ActivationEvent,
  props: Record<string, unknown> = {},
): Promise<void> {
  scheduleAnalytics(async () => {
    if (!(await isActivationEligible(userId))) return;
    recordServerCapture({ distinctId: String(userId), event, properties: props });
  });
}
