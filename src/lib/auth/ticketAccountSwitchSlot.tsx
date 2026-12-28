"use client";

import { useEffect, useState } from "react";
import { useFlag } from "@/hooks/useFlag";
import {
  ACTIVE_ACCOUNT_TAB,
  accountTabShouldReload,
  consumeAccountSwitchNotice,
  signedInUserId,
  syncSwitchedAccountTabs,
} from "@/lib/auth/ticketDetailLocator";
import { HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG } from "@/lib/flags/keys";

const SHARED_ACCOUNT_PATH =
  /^\/(?:(?:inbox|my-tasks|all-tasks|scheduled|calendar|chat|reminders|archived|agents|settings(?:\/[^/]+)?)\/?)?$/;

function leaveAccountPagesOnSwitch(loadedAccountId: number) {
  consumeAccountSwitchNotice();
  try {
    window.localStorage.setItem(ACTIVE_ACCOUNT_TAB, String(loadedAccountId));
  } catch (error) {
    console.debug("[account-switch] storage unavailable", error);
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== ACTIVE_ACCOUNT_TAB || !accountTabShouldReload(loadedAccountId, event.newValue)) return;
    if (SHARED_ACCOUNT_PATH.test(window.location.pathname)) window.location.reload();
    else window.location.assign("/inbox");
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function TicketAccountSwitchSlot() {
  const [userId] = useState(signedInUserId);
  const stopBoomerang = useFlag(HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG);
  useEffect(stopBoomerang ? (): void | (() => void) => {
    if (userId > 0) return leaveAccountPagesOnSwitch(userId);
  } : (): void | (() => void) => {
    if (userId > 0) return syncSwitchedAccountTabs(userId, () => {});
  }, [userId, stopBoomerang]);
  return null;
}
