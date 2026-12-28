import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { ACCOUNT_SWITCH_GUARD } from "@/lib/auth/ticketDetailLocator";
import type { UserId } from "@/lib/ids";

async function siblingSwitchUrl(userId: UserId, to: string): Promise<string | null> {
  if (process.env.BETTER_AUTH_ENABLED !== "1") return null;
  try {
    if ((await cookies()).get(ACCOUNT_SWITCH_GUARD)) return null;
    const { accountSwitchDestination, accountSwitchHandoff, siblingAccountSwitch } = await import("@/lib/auth/ticketAccountSwitch");
    const destination = accountSwitchDestination(to);
    if (!destination) return null;
    const decision = await siblingAccountSwitch(await headers(), userId, destination.target);
    if (decision.action !== "switch") return null;
    const handoff = accountSwitchHandoff(userId, destination.path);
    return `/api/auth/ticket-account-switch?to=${encodeURIComponent(destination.path)}&h=${encodeURIComponent(handoff)}`;
  } catch {
    return null;
  }
}

export async function switchToSiblingAccount(userId: UserId | number, to: string) {
  const url = await siblingSwitchUrl(userId as UserId, to);
  if (url) redirect(url);
}
