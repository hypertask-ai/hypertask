import { NextResponse } from "next/server";
import { z } from "zod";

import {
  ACCOUNT_SWITCH_GUARD,
  TICKET_ACCOUNT_SWITCH_CHOOSE,
  TICKET_ACCOUNT_SWITCHED,
  ticketDetailFields,
  type TicketDetailLocator,
} from "@/lib/auth/ticketDetailLocator";
import {
  accountSwitchDestination,
  accountSwitchHandoffValid,
  siblingAccountSwitch,
  resolveTicketAccountSwitch,
  resolveBoardAccountSwitch,
  siblingSessions,
  type AccountSwitchTarget,
  type DeviceAccount,
} from "@/lib/auth/ticketAccountSwitch";
import {
  claimTicketAccountSwitchAttempt,
  getTicketAccountSwitchClientIp,
} from "@/lib/auth/ticketAccountSwitchRateLimit";
import { auth } from "@/lib/auth/betterAuth";
import { getServerCookieUser } from "@/lib/auth/serverUser";
import { getRequestBaseUrl } from "@/lib/auth/requestBaseUrl";
import type { ProjectId, UserId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function trustedMutationOrigin(request: Request) {
  return request.headers.get("origin") === new URL(getRequestBaseUrl(request)).origin;
}

function jsonAction(action: "stay" | "choose" | "switch") {
  return NextResponse.json(
    { action },
    { headers: { "cache-control": "private, no-store" } },
  );
}

function ticketPath(locator: TicketDetailLocator | null) {
  return locator ? `/detail/${locator.projectSlug}/${locator.uniqueIndex}` : "/inbox";
}

function pageReturn(request: Request, path: string) {
  const response = NextResponse.redirect(new URL(path, request.url), 303);
  response.headers.set("cache-control", "private, no-store");
  return response;
}

async function deviceAccounts(request: Request): Promise<DeviceAccount[]> {
  if (process.env.BETTER_AUTH_ENABLED !== "1") return [];
  const sessions = await auth.api.listDeviceSessions({ headers: request.headers });
  if (!Array.isArray(sessions)) return [];
  const accounts: DeviceAccount[] = [];
  for (const row of sessions) {
    const userId = Number(row?.user?.id) as UserId;
    const sessionToken = row?.session?.token;
    if (!Number.isInteger(userId) || userId <= 0) continue;
    if (typeof sessionToken !== "string" || sessionToken.length === 0) continue;
    accounts.push({ userId, sessionToken });
  }
  return accounts;
}

const accountSwitchJsonBodySchema = z.object({
  projectSlug: z.unknown().optional(),
  uniqueIndex: z.unknown().optional(),
  projectId: z.unknown().optional(),
});

const accountSwitchProjectId = z.number().int().positive().max(2_147_483_647);

async function readRequest(request: Request): Promise<{ locator: TicketDetailLocator | null; page: boolean; projectId?: ProjectId }> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const parsed = accountSwitchJsonBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return { locator: null, page: false };
    return {
      locator: ticketDetailFields(parsed.data.projectSlug, parsed.data.uniqueIndex),
      page: false,
      projectId: accountSwitchProjectId.safeParse(parsed.data.projectId).data as ProjectId | undefined,
    };
  }
  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    try {
      const form = await request.formData();
      return { locator: ticketDetailFields(form.get("projectSlug"), form.get("uniqueIndex")), page: true };
    } catch {
      return { locator: null, page: true };
    }
  }
  return { locator: null, page: false };
}

function finish(request: Request, page: boolean, action: "stay" | "choose" | "switch", locator: TicketDetailLocator | null, setCookies: string[] = []) {
  const response = page ? pageReturn(request, ticketPath(locator)) : jsonAction(action);
  if (page && action === "choose") {
    response.headers.append("set-cookie", `${TICKET_ACCOUNT_SWITCH_CHOOSE}=choose; Path=/; Max-Age=30; SameSite=Lax`);
  }
  for (const cookie of setCookies) response.headers.append("set-cookie", cookie);
  if (action === "switch") {
    response.headers.append("set-cookie", `${TICKET_ACCOUNT_SWITCHED}=1; Path=/; Max-Age=30; SameSite=Lax`);
  }
  return response;
}

export async function POST(request: Request) {
  const { locator, page, projectId } = await readRequest(request);
  if (!trustedMutationOrigin(request)) return finish(request, page, "stay", locator);
  const user = await getServerCookieUser();
  if (!user) return finish(request, page, "stay", locator);
  const enabled = true;
  if (!enabled || (!locator && !projectId)) return finish(request, page, "stay", locator);

  const clientIp = getTicketAccountSwitchClientIp(request);
  if (!clientIp) return finish(request, page, "stay", locator);
  let attempt;
  try {
    attempt = await claimTicketAccountSwitchAttempt(user.id as UserId, clientIp);
  } catch {
    return finish(request, page, "stay", locator);
  }
  if (!attempt.allowed) return finish(request, page, "stay", locator);

  let accounts: DeviceAccount[] = [];
  try {
    accounts = await deviceAccounts(request);
  } catch {
    return finish(request, page, "stay", locator);
  }
  let siblings: DeviceAccount[] = [];
  try {
    siblings = await siblingSessions(accounts.filter((account) => account.userId !== user.id));
  } catch {
    return finish(request, page, "stay", locator);
  }
  if (siblings.length === 0) return finish(request, page, "stay", locator);

  let decision: Awaited<ReturnType<typeof resolveTicketAccountSwitch>>;
  try {
    if (projectId) {
      decision = await resolveBoardAccountSwitch(user.id as UserId, projectId, siblings);
    } else if (locator) {
      decision = await resolveTicketAccountSwitch({
        enabled,
        currentUserId: user.id as UserId,
        projectSlug: locator.projectSlug,
        uniqueIndex: locator.uniqueIndex,
        accounts: siblings,
      });
    } else {
      return finish(request, page, "stay", locator);
    }
  } catch {
    return finish(request, page, "stay", locator);
  }
  if (decision.action !== "switch") return finish(request, page, decision.action, locator);
  if (projectId) return NextResponse.json(decision, { headers: { "cache-control": "private, no-store" } });

  try {
    const switched = await auth.api.setActiveSession({
      body: { sessionToken: decision.sessionToken },
      headers: request.headers,
      asResponse: true,
    });
    if (!switched.ok) return finish(request, page, "stay", locator);
    const cookies = typeof switched.headers.getSetCookie === "function"
      ? switched.headers.getSetCookie()
      : [];
    if (cookies.length === 0) return finish(request, page, "stay", locator);
    return finish(request, page, "switch", locator, cookies);
  } catch {
    return finish(request, page, "stay", locator);
  }
}

function topLevelNavigation(request: Request) {
  const mode = request.headers.get("sec-fetch-mode");
  const dest = request.headers.get("sec-fetch-dest");
  if (mode === "no-cors" || (dest && dest !== "document" && dest !== "empty")) return false;
  const site = request.headers.get("sec-fetch-site");
  if (!site || site === "same-origin" || site === "none") return true;
  return mode === "navigate" && dest === "document";
}

function prefetching(request: Request) {
  return request.headers.has("next-router-prefetch")
    || [request.headers.get("sec-purpose"), request.headers.get("purpose")].some((value) => value?.includes("prefetch"));
}

function previousBoardCookie(target: AccountSwitchTarget) {
  const projectId = target.kind === "board" ? target.projectId : Number(/^project-(\d+)$/.exec(target.projectSlug)?.[1]);
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return projectId > 0 ? `previousBoard=project-${projectId}|&|; Path=/; Max-Age=604800; SameSite=Lax${secure}` : null;
}

export async function GET(request: Request) {
  if (prefetching(request)) {
    const { HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG, isFeatureEnabled } = await import("@/lib/flags");
    const viewer = await getServerCookieUser();
    if (viewer && await isFeatureEnabled(HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG, viewer.id)) {
      return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
    }
  }
  const query = new URL(request.url).searchParams;
  const destination = accountSwitchDestination(query.get("to"));
  const response = pageReturn(request, destination?.path ?? "/inbox");
  response.headers.append("set-cookie", `${ACCOUNT_SWITCH_GUARD}=1; Path=/; Max-Age=10; SameSite=Lax`);
  const user = destination && topLevelNavigation(request) ? await getServerCookieUser() : null;
  const clientIp = getTicketAccountSwitchClientIp(request);
  if (!destination || !user || !clientIp || !accountSwitchHandoffValid(query.get("h"), user.id as UserId, destination.path)) return response;
  try {
    if (!(await claimTicketAccountSwitchAttempt(user.id as UserId, clientIp)).allowed) return response;
    const decision = await siblingAccountSwitch(request.headers, user.id as UserId, destination.target);
    if (decision.action !== "switch") return response;
    const switched = await auth.api.setActiveSession({
      body: { sessionToken: decision.sessionToken },
      headers: request.headers,
      asResponse: true,
    });
    if (!switched.ok) return response;
    for (const cookie of switched.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
    const board = previousBoardCookie(destination.target);
    if (board) response.headers.append("set-cookie", board);
  } catch {}
  return response;
}
