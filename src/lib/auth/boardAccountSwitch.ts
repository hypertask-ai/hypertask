"use client";

import { switchAccount } from "@/lib/auth/accounts";
import { accountSwitchTabHidden, signedInUserId, ticketAccountSwitchAttemptFresh } from "@/lib/auth/ticketDetailLocator";

export async function submitBoardAccountSwitch(enabled: boolean) {
  if (accountSwitchTabHidden()) return;
  if (!enabled || !signedInUserId() || !document.getElementById("unauthorized-title")) return;
  const { pathname, search, hash } = window.location;
  if (pathname !== "/project" && pathname !== "/project/") return;
  const id = new URLSearchParams(search).get("id");
  const projectId = Number(id);
  if (!id || !Number.isSafeInteger(projectId) || projectId <= 0) return;
  const returnTo = pathname + search + hash;
  try {
    const storage = window.sessionStorage;
    const attemptKey = `board-account-switch:${projectId}`;
    if (ticketAccountSwitchAttemptFresh(storage.getItem(attemptKey))) return;
    storage.setItem(attemptKey, String(Date.now()));
    const response = await fetch("/api/auth/ticket-account-switch", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    if (!response.ok) return;
    const decision = await response.json();
    if (accountSwitchTabHidden()) return;
    if (window.location.pathname + window.location.search + window.location.hash !== returnTo) return;
    if (decision.action === "switch" && typeof decision.sessionToken === "string" && decision.sessionToken) {
      await switchAccount(decision.sessionToken, returnTo);
    }
  } catch {}
}
