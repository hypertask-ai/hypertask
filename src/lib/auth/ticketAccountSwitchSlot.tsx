"use client";

import { useEffect } from "react";
import {
  signedInUserId,
  syncSwitchedAccountTabs,
} from "@/lib/auth/ticketDetailLocator";

export function TicketAccountSwitchSlot() {
  const userId = signedInUserId();
  useEffect(() => {
    if (userId > 0) return syncSwitchedAccountTabs(userId, () => {});
  }, [userId]);
  return null;
}
