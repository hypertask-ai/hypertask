import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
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
  userId: UserId;
  sessionToken: string;
};

export type TicketAccountSwitch =
  | { action: "stay" }
  | { action: "choose" }
  | { action: "switch"; sessionToken: string };

const PREFIXED_TICKET = /^[A-Za-z0-9][A-Za-z0-9_-]*-\d+$/;

async function readNumberedTicket(
  userId: UserId,
  slug: { projectId: ProjectId; uniqueIndex: number },
): Promise<{ id: TaskId } | null> {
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
      relationLoadStrategy: "join",
      select: { task: { select: { id: true, projectId: true, uniqueIndex: true } } },
    }),
  ]);
  if (visible) return { id: visible.id as TaskId };
  const follow = !live && alias?.task ? alias.task : null;
  if (!follow) return null;
  const destination = await prisma.task.findFirst({
    where: taskWhere(follow, userId),
    select: { id: true },
  });
  return destination ? { id: destination.id as TaskId } : null;
}

export async function openTicketForAccount(
  userId: UserId,
  projectSlug: string,
  uniqueIndex: string,
): Promise<{ id: TaskId } | null> {
  if (!Number.isInteger(userId) || userId <= 0) return null;
  if (PREFIXED_TICKET.test(uniqueIndex)) {
    const projectId = parseProjectSlug(projectSlug);
    if (!Number.isInteger(projectId)) return null;
    const task = await findTaskByTicketNumber(uniqueIndex, userId, projectId);
    return task ? { id: task.id as TaskId } : null;
  }
  const slug = parseDetailSlug([projectSlug, uniqueIndex]);
  if (!slug) return null;
  return readNumberedTicket(userId, slug as { projectId: ProjectId; uniqueIndex: number });
}

export async function siblingSessions(
  accounts: DeviceAccount[],
  now = new Date(),
): Promise<DeviceAccount[]> {
  const candidates = accounts.filter((account) =>
    Number.isInteger(account.userId) && account.userId > 0
    && typeof account.sessionToken === "string" && account.sessionToken.length > 0);
  if (candidates.length === 0) return [];
  const uniqueTokens = [...new Set(candidates.map((account) => account.sessionToken))];
  const rows = await prisma.betterAuthSession.findMany({
    where: { token: { in: uniqueTokens }, expiresAt: { gt: now } },
    select: { token: true, userId: true },
  });
  const ownerByToken = new Map(rows.map((row) => [row.token, row.userId]));
  const verified: DeviceAccount[] = [];
  const seen = new Set<number>();
  for (const account of candidates) {
    if (seen.has(account.userId)) continue;
    if (ownerByToken.get(account.sessionToken) !== account.userId) continue;
    seen.add(account.userId);
    verified.push({ userId: account.userId, sessionToken: account.sessionToken });
  }
  return verified;
}

export function decideTicketAccountSwitch(
  currentUserId: UserId,
  accounts: DeviceAccount[],
  canOpen: (userId: UserId) => boolean,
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
  currentUserId: UserId,
  projectId: ProjectId,
  accounts: DeviceAccount[],
): Promise<TicketAccountSwitch> {
  const canOpen = async (userId: UserId) => Boolean(await prisma.project.findFirst({
    where: { id: projectId, status: "Normal", ...getProjectWhere(userId) },
    select: { id: true },
  }));
  if (await canOpen(currentUserId)) return { action: "stay" };
  const siblings = accounts.filter((account) => account.userId !== currentUserId);
  const access = await Promise.all(siblings.map((account) => canOpen(account.userId)));
  const openers = siblings.filter((_, index) => access[index]);
  return decideTicketAccountSwitch(currentUserId, openers, () => true);
}

export async function resolveTicketAccountSwitch(input: {
  enabled: boolean;
  currentUserId: UserId;
  projectSlug: string;
  uniqueIndex: string;
  accounts: DeviceAccount[];
}): Promise<TicketAccountSwitch> {
  if (!input.enabled) return { action: "stay" };
  if (await openTicketForAccount(input.currentUserId, input.projectSlug, input.uniqueIndex)) {
    return { action: "stay" };
  }
  const siblingIds = [...new Set(input.accounts.map((account) => account.userId))]
    .filter((userId) => Number.isInteger(userId) && userId !== input.currentUserId);
  const tickets = await Promise.all(
    siblingIds.map((userId) => openTicketForAccount(userId, input.projectSlug, input.uniqueIndex)),
  );
  const openIds = new Set(siblingIds.filter((_, index) => tickets[index]));
  return decideTicketAccountSwitch(
    input.currentUserId,
    input.accounts,
    (userId) => openIds.has(userId),
  );
}

export type AccountSwitchTarget =
  | { kind: "board"; projectId: ProjectId }
  | { kind: "ticket"; projectSlug: string; uniqueIndex: string };

export async function siblingAccountSwitch(
  headers: Headers,
  currentUserId: UserId,
  target: AccountSwitchTarget,
): Promise<TicketAccountSwitch> {
  if (process.env.BETTER_AUTH_ENABLED !== "1") return { action: "stay" };
  const sessions = await auth.api.listDeviceSessions({ headers });
  const accounts = (Array.isArray(sessions) ? sessions : [])
    .map((row) => ({ userId: Number(row?.user?.id) as UserId, sessionToken: String(row?.session?.token ?? "") }))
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
    return { path: url.pathname + url.search, target: { kind: "board", projectId: Number(id) as ProjectId } };
  }
  const ticket = ticketDetailLocator(url.pathname);
  if (!ticket) return null;
  return { path: `/detail/${ticket.projectSlug}/${ticket.uniqueIndex}${url.search}`, target: { kind: "ticket", ...ticket } };
}

function handoffSignature(userId: UserId, path: string, exp: number) {
  return createHmac("sha256", getSessionSecret()).update(`account-switch|${userId}|${exp}|${path}`).digest("base64url");
}

export function accountSwitchHandoff(userId: UserId, path: string, exp = Math.floor(Date.now() / 1000) + 30) {
  return `${exp}.${handoffSignature(userId, path, exp)}`;
}

export function accountSwitchHandoffValid(token: string | null, userId: UserId, path: string) {
  const [rawExp, signature = ""] = token?.split(".") ?? [];
  const exp = Number(rawExp);
  if (!Number.isSafeInteger(exp) || exp * 1000 < Date.now()) return false;
  const expected = Buffer.from(accountSwitchHandoff(userId, path, exp));
  const given = Buffer.from(`${exp}.${signature}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
