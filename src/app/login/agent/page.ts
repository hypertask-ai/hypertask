import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { loadCurrentUser } from "@/lib/auth/currentUser";
import { requireDevicePairingEnabled } from "@/lib/auth/devicePairing";
import type { UserId } from "@/lib/ids";
import { HTPR_7552_AGENT_CODE_SIGNIN_FLAG, isFeatureEnabled } from "@/lib/flags";

export const metadata = { title: "Sign in an agent", robots: "noindex, nofollow" };
export const dynamic = "force-dynamic";

export default async function AgentSignInPage() {
  const user = await loadCurrentUser(await headers());
  const userId = user?.userId ?? 0;
  if (!await isFeatureEnabled(HTPR_7552_AGENT_CODE_SIGNIN_FLAG, userId)) notFound();
  if (!user) redirect("/login?returnTo=%2Flogin%2Fagent");
  if (user.agentId || user.source === "cli-bearer") notFound();
  try { await requireDevicePairingEnabled(user.userId as UserId); } catch { notFound(); }
  redirect("/cli-auth?agent=1");
}
