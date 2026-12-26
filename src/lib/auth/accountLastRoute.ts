"use client";

import { useFlag } from "@/hooks/useFlag";
import { getActiveAccountId, switchAccount, type SwitchAccount } from "@/lib/auth/accounts";
import { ACCOUNT_SWITCH_GUARD } from "@/lib/auth/ticketDetailLocator";
import { HTPR_10877_REMEMBER_ACCOUNT_VIEW_FLAG } from "@/lib/flags/definitions/htpr-10877-remember-account-view";

const ACCOUNT_LAST_ROUTE = "ht-account-last-route";
const RESTORED_ROUTE_GUARD_SECONDS = 5;
const MAX_ROUTE_LENGTH = 2048;
const PARSE_ORIGIN = "https://route.invalid";
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f\\]/;
const EXCLUDED_ROUTE =
  /^\/(?:login|signup|signout|logout|unauthorized|verify-email|reset|invite|api|auth|oauth|cli-auth|share|demo)(?:\/|$)/i;

type AccountRoutes = Record<string, unknown>;

export function safeAccountReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > MAX_ROUTE_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || UNSAFE_CHARACTERS.test(raw)) return null;
  if (!URL.canParse(raw, PARSE_ORIGIN)) return null;
  const { origin, pathname } = new URL(raw, PARSE_ORIGIN);
  if (origin !== PARSE_ORIGIN || pathname.startsWith("//") || EXCLUDED_ROUTE.test(pathname)) return null;
  return raw;
}

const isAccountId = (accountId: number) => Number.isSafeInteger(accountId) && accountId > 0;

function readRoutes(): AccountRoutes {
  try {
    const routes: unknown = JSON.parse(window.localStorage.getItem(ACCOUNT_LAST_ROUTE) ?? "{}");
    return routes && typeof routes === "object" && !Array.isArray(routes) ? { ...routes } : {};
  } catch (error) {
    console.debug("[account-switch] remembered views not read", error);
    return {};
  }
}

function writeRoutes(routes: AccountRoutes) {
  try {
    window.localStorage.setItem(ACCOUNT_LAST_ROUTE, JSON.stringify(routes));
  } catch (error) {
    console.debug("[account-switch] remembered views not saved", error);
  }
}

export function rememberAccountRoute(accountId: number, route: string) {
  const safeRoute = safeAccountReturnPath(route);
  if (isAccountId(accountId) && safeRoute) writeRoutes({ ...readRoutes(), [accountId]: safeRoute });
}

export function readRememberedAccountRoute(accountId: number): string | null {
  return isAccountId(accountId) ? safeAccountReturnPath(readRoutes()[accountId]) : null;
}

export function clearRememberedAccountRoute(accountId: number) {
  const { [accountId]: cleared, ...routes } = readRoutes();
  if (cleared !== undefined) writeRoutes(routes);
}

const withoutHash = (route: string) => route.split("#", 1)[0];

function setRestoredRouteGuard(maxAgeSeconds: number) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${ACCOUNT_SWITCH_GUARD}=${maxAgeSeconds > 0 ? "1" : ""}; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax${secure}`;
}

async function switchToRememberedView(account: SwitchAccount): Promise<boolean> {
  const here = window.location.pathname + window.location.search + window.location.hash;
  const activeId = getActiveAccountId();
  const pageUnavailable = Boolean(document.getElementById("unauthorized-title"));
  if (activeId !== null && !pageUnavailable) rememberAccountRoute(Number(activeId), here);

  const route = readRememberedAccountRoute(account.id);
  if (route) setRestoredRouteGuard(RESTORED_ROUTE_GUARD_SECONDS);
  const switched = await switchAccount(account.sessionToken, route ?? "/inbox");
  if (!switched) {
    if (route) setRestoredRouteGuard(0);
    return false;
  }
  if (!route) return true;

  clearRememberedAccountRoute(account.id);
  const onlyHashChanges = route !== here && withoutHash(route) === withoutHash(here);
  if (onlyHashChanges) window.location.reload();
  return true;
}

const switchToInbox = (account: SwitchAccount) => switchAccount(account.sessionToken);

export function useRememberedAccountSwitch() {
  const rememberView = useFlag(HTPR_10877_REMEMBER_ACCOUNT_VIEW_FLAG);
  return rememberView ? switchToRememberedView : switchToInbox;
}
