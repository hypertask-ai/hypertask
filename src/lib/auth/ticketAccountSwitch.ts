import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_6868_TICKET_PREFIX_FLAG } from "@/lib/flags/definitions/htpr-6868-ticket-prefix";
import { HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG } from "@/lib/flags/definitions/htpr-9621-auto-switch-account";
import { HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG } from "@/lib/flags/definitions/htpr-9819-board-link-auto-switch";
import { auth } from "@/lib/auth/betterAuth";
import { ticketDetailLocator } from "@/lib/auth/ticketDetailLocator";
import { getSessionSecret } from "@/lib/auth/session";
import { createHmac, timingSafeEqual } from "crypto";
import { Status } from "@prisma/client";
import {
  findTaskByTicketNumber,
  parseDetailSlug,
  parseProjectSlug,
  taskWhere,
} from "@/utils/controllers/taskDetail/load";

export type DeviceAccount = {
  userId: number;
  sessionToken: string;
};

export type TicketAccountSwitch =
  | { action: "stay" }
  | { action: "choose" }
  | { action: "switch"; sessionToken: string };

const PREFIXED_TICKET = /^[A-Za-z0-9][A-Za-z0-9_-]*-\d+$/;

async function readNumberedTicket(
  userId: number,
  slug: { projectId: number; uniqueIndex: number },
): Promise<{ id: number } | null> {
  const [visible, live, alias] = await Promise.all([
    prisma.task.findFirst({
      where: taskWhere(slug, userId),
      select: { id: true },
    }),
    prisma.task.findFirst({
      where: { ...slug, status: { not: Status.Deleted } },
      select: { id: true },
    }),
    prisma.taskNumberAlias.findUnique({
      where: { projectId_uniqueIndex: slug },
      select: { task: { select: { id: true, projectId: true, uniqueIndex: true } } },
    }),
  ]);
  const follow = !live && alias?.task ? alias.task : null;
  const destination = await prisma.task.findFirst({
    where: taskWhere(follow ?? slug, userId),
    select: { id: true },
  });
  if (visible) return { id: visible.id };
  if (!follow || !destination) return null;
  return { id: destination.id };
}

export async function openTicketForAccount(
  userId: number,
  projectSlug: string,
  uniqueIndex: string,
): Promise<{ id: number } | null> {
  if (!Number.isInteger(userId) || userId <= 0) return null;
  if (PREFIXED_TICKET.test(uniqueIndex)) {
    if (!(await isFeatureEnabled(HTPR_6868_TICKET_PREFIX_FLAG, userId))) return null;
    const projectId = parseProjectSlug(projectSlug);
    if (!Number.isInteger(projectId)) return null;
    const task = await findTaskByTicketNumber(uniqueIndex, userId, projectId);
    return task ? { id: task.id } : null;
  }
  const slug = parseDetailSlug([projectSlug, uniqueIndex]);
  if (!slug) return null;
  return readNumberedTicket(userId, slug);
}

export async function siblingSessions(
  accounts: DeviceAccount[],
  now = new Date(),
): Promise<DeviceAccount[]> {
  const verified: DeviceAccount[] = [];
  const seen = new Set<number>();
  for (const account of accounts) {
    if (!Number.isInteger(account.userId) || account.userId <= 0) continue;
    if (typeof account.sessionToken !== "string" || account.sessionToken.length === 0) continue;
    if (seen.has(account.userId)) continue;
    const row = await prisma.betterAuthSession.findFirst({
      where: {
        token: account.sessionToken,
        userId: account.userId,
        expiresAt: { gt: now },
      },
      select: { userId: true },
    });
    if (!row || row.userId !== account.userId) continue;
    seen.add(account.userId);
    verified.push({ userId: account.userId, sessionToken: account.sessionToken });
  }
  return verified;
}

export function decideTicketAccountSwitch(
  currentUserId: number,
  accounts: DeviceAccount[],
  canOpen: (userId: number) => boolean,
): TicketAccountSwitch {
  const openers: DeviceAccount[] = [];
  const seen = new Set<number>();
  for (const account of accounts) {
    if (!Number.isInteger(account.userId) || account.userId <= 0) continue;
    if (account.userId === currentUserId) continue;
    if (typeof account.sessionToken !== "string" || account.sessionToken.length === 0) continue;
    if (seen.has(account.userId)) continue;
    seen.add(account.userId);
    if (!canOpen(account.userId)) continue;
    openers.push(account);
  }
  if (openers.length === 1) return { action: "switch", sessionToken: openers[0].sessionToken };
  if (openers.length > 1) return { action: "choose" };
  return { action: "stay" };
}

export async function resolveBoardAccountSwitch(
  currentUserId: number,
  projectId: number,
  accounts: DeviceAccount[],
): Promise<TicketAccountSwitch> {
  const canOpen = async (userId: number) => Boolean(await prisma.project.findFirst({
    where: { id: projectId, status: "Normal", ...getProjectWhere(userId) },
    select: { id: true },
  }));
  if (await canOpen(currentUserId)) return { action: "stay" };
  const openers: DeviceAccount[] = [];
  for (const account of accounts) {
    if (account.userId !== currentUserId && await canOpen(account.userId)) openers.push(account);
  }
  return decideTicketAccountSwitch(currentUserId, openers, () => true);
}

export async function resolveTicketAccountSwitch(input: {
  enabled: boolean;
  currentUserId: number;
  projectSlug: string;
  uniqueIndex: string;
  accounts: DeviceAccount[];
}): Promise<TicketAccountSwitch> {
  if (!input.enabled) return { action: "stay" };
  if (await openTicketForAccount(input.currentUserId, input.projectSlug, input.uniqueIndex)) {
    return { action: "stay" };
  }
  const open = new Map<number, boolean>();
  for (const account of input.accounts) {
    if (!Number.isInteger(account.userId) || open.has(account.userId) || account.userId === input.currentUserId) continue;
    open.set(
      account.userId,
      Boolean(await openTicketForAccount(account.userId, input.projectSlug, input.uniqueIndex)),
    );
  }
  return decideTicketAccountSwitch(
    input.currentUserId,
    input.accounts,
    (userId) => open.get(userId) === true,
  );
}

export type AccountSwitchTarget =
  | { kind: "board"; projectId: number }
  | { kind: "ticket"; projectSlug: string; uniqueIndex: string };

export async function siblingAccountSwitch(
  headers: Headers,
  currentUserId: number,
  target: AccountSwitchTarget,
): Promise<TicketAccountSwitch> {
  if (process.env.BETTER_AUTH_ENABLED !== "1") return { action: "stay" };
  const flag = target.kind === "board" ? HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG : HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG;
  if (!(await isFeatureEnabled(flag, currentUserId))) return { action: "stay" };
  const sessions = await auth.api.listDeviceSessions({ headers });
  const accounts = (Array.isArray(sessions) ? sessions : [])
    .map((row) => ({ userId: Number(row?.user?.id), sessionToken: String(row?.session?.token ?? "") }))
    .filter((account) => account.userId !== currentUserId);
  const siblings = (await siblingSessions(accounts)).sort((a, b) => a.userId - b.userId);
  for (const sibling of siblings) {
    const decision = target.kind === "board"
      ? await resolveBoardAccountSwitch(currentUserId, target.projectId, [sibling])
      : await resolveTicketAccountSwitch({ enabled: true, currentUserId, ...target, accounts: [sibling] });
    if (decision.action === "switch") return decision;
  }
  return { action: "stay" };
}

const PATH_BASE = "https://app.invalid";

export function accountSwitchDestination(to: string | null): { path: string; target: AccountSwitchTarget } | null {
  if (!to?.startsWith("/") || to.startsWith("//") || to.includes("\\")) return null;
  let url: URL;
  try {
    url = new URL(to, PATH_BASE);
  } catch {
    return null;
  }
  if (url.origin !== PATH_BASE) return null;
  if (url.pathname === "/project") {
    const id = url.searchParams.get("id") ?? "";
    if (!/^[1-9]\d{0,14}$/.test(id)) return null;
    return { path: url.pathname + url.search, target: { kind: "board", projectId: Number(id) } };
  }
  const ticket = ticketDetailLocator(url.pathname);
  if (!ticket) return null;
  return { path: `/detail/${ticket.projectSlug}/${ticket.uniqueIndex}${url.search}`, target: { kind: "ticket", ...ticket } };
}

function handoffSignature(userId: number, path: string, exp: number) {
  return createHmac("sha256", getSessionSecret()).update(`account-switch|${userId}|${exp}|${path}`).digest("base64url");
}

export function accountSwitchHandoff(userId: number, path: string, exp = Math.floor(Date.now() / 1000) + 30) {
  return `${exp}.${handoffSignature(userId, path, exp)}`;
}

export function accountSwitchHandoffValid(token: string | null, userId: number, path: string) {
  const [rawExp, signature = ""] = token?.split(".") ?? [];
  const exp = Number(rawExp);
  if (!Number.isSafeInteger(exp) || exp * 1000 < Date.now()) return false;
  const expected = Buffer.from(accountSwitchHandoff(userId, path, exp));
  const given = Buffer.from(`${exp}.${signature}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
