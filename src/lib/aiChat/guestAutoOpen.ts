import { isGuestUser } from "@/lib/demo/guest";
import type { ProjectId, UserId } from "@/lib/ids";
import type { AiChatAutoOpenKey } from "./autoOpenPreferences";

export function guestAutoOpenAllowed({
  user,
  page,
  mobile,
}: {
  user: { uid?: string | null } | null | undefined;
  page: AiChatAutoOpenKey | null;
  mobile: boolean;
}): boolean {
  if (mobile || page !== "aiChatOpenBoards") return false;
  return isGuestUser(user);
}

export function signedInBoardAutoOpenAllowed({
  manualChat,
  page,
  mobile,
  savedPreference,
  pinned,
}: {
  manualChat: boolean;
  page: AiChatAutoOpenKey | null;
  mobile: boolean;
  savedPreference: boolean;
  pinned: boolean;
}): boolean {
  if (manualChat || page === null) return false;
  return savedPreference || (pinned && !mobile);
}

export function sidebarOnboardingAutoOpenAllowed({
  user,
  page,
  mobile,
}: {
  user: { id?: UserId | number | null; uid?: string | null } | null | undefined;
  page: AiChatAutoOpenKey | null;
  mobile: boolean;
}): boolean {
  if (mobile || page !== "aiChatOpenBoards" || !user?.id) return false;
  return !isGuestUser(user);
}

let welcomeBoards: (ProjectId | number)[] = [];
let welcomeListeners: Array<() => void> = [];
function notifyWelcome() { queueMicrotask(() => welcomeListeners.forEach((listener) => listener())); }
export function markSidebarOnboardingWelcome(projectId: ProjectId | number): void {
  if (projectId > 0 && !welcomeBoards.includes(projectId)) { welcomeBoards = [...welcomeBoards, projectId]; notifyWelcome(); }
}
export function clearSidebarOnboardingWelcome(projectId: ProjectId | number): void {
  if (welcomeBoards.includes(projectId)) { welcomeBoards = welcomeBoards.filter((id) => id !== projectId); notifyWelcome(); }
}
export function hasSidebarOnboardingWelcome(projectId: ProjectId | number): boolean { return welcomeBoards.includes(projectId); }
export function subscribeSidebarOnboardingWelcome(listener: () => void): () => void {
  welcomeListeners = [...welcomeListeners, listener];
  return () => { welcomeListeners = welcomeListeners.filter((item) => item !== listener); };
}
