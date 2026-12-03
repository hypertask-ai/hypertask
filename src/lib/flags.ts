import type {
  FeatureFlagMode as PrismaFeatureFlagMode,
  PrismaClient,
  Prisma,
} from "@prisma/client";
import prisma from "@/lib/prisma";
import { cache } from "react";
import type { RawFlagMode } from "@/lib/flags/modeCache";
import { FEATURE_FLAG_DEFINITIONS } from "@/lib/flags/definitions";
import type { FeatureFlagDefinition, FeatureFlagKind } from "@/lib/flags/definitions";

import {
  HTPR_7042_NEON_WORK_AVOIDANCE_FLAG,
} from "@/lib/flags/keys";

export * from "@/lib/flags/keys";
export type { FeatureFlagKind } from "@/lib/flags/definitions";
export function withFeatureFlagSnapshot<T>(run: () => T): T {
  const { withFeatureFlagSnapshot } = require("@/lib/flags/modeCache") as typeof import("@/lib/flags/modeCache");
  return withFeatureFlagSnapshot(run);
}

async function withFlagModeInvalidation<T>(write: () => Promise<T>): Promise<T> {
  if (!process.env.REDIS_URL) return write();
  const { withFlagModeInvalidation } = await import("@/lib/flags/modeCache");
  return withFlagModeInvalidation(write);
}

export const FEATURE_FLAG_OWNER_USER_ID = 6;
export const FEATURE_FLAG_SWEEP_AGENT_ID = "85b985ac-afe8-41a3-a1ac-d9549a9310c7";
const FEATURE_FLAG_OWNER = {
  userId: FEATURE_FLAG_OWNER_USER_ID,
  email: "valentin.yeo@gmail.com",
} as const;
export const FEATURE_FLAG_QA_USER_ID = 985;
export const FEATURE_FLAG_QA_USER = {
  userId: FEATURE_FLAG_QA_USER_ID,
  email: "valentin@hypertask.ai",
} as const;

export const RETIRED_FEATURE_FLAG_KEYS = new Set([
  "htpr-7190-mcp-resource-host",
  "htpr-7390-mcp-handshake-feedback",
  "htpr-8200-blocker-list",
  "htpr-8453-unknown-tool-hint",
  "htpr-7118-mcp-agent-create",
  "htpr-7220-legacy-sse-keepalive",
  "htpr-7179-agent-team-bound",
  "htpr-7691-idempotent-archive",
  "htpr-7761-chat-image-urls",
  "htpr-7074-phone-workspace-width",
  "htpr-8435-page-export-tables",
  "htpr-8977-indexed-ticket-lookup",
  "htpr-8977-materialized-ticket-lookup",
  "htpr-9015-search-lookups",
  "htpr-9063-comment-audience",
  "htpr-8971-card-settings",
  "htpr-8970-calm-cards",
  "htpr-3533-google-calendar",
  "htpr-7363-chat-task-writer",
  "htpr-8951-board-github-repos",
  "htpr-7854-ai-thinking-opt-in",
  "htpr-7758-progressive-chat-create",
  "htpr-8262-agent-lane-collapse",
  "htpr-7915-auto-model",
  "htpr-8084-cross-team-agents",
  "htpr-8215-agent-archive-delete",
  "htpr-8101-vercel-budget-alerts",
  "htpr-7699-desktop-cli-token",
  "htpr-8846-agent-lane-on-readable-board",
  "htpr-8263-full-screen-chat-cleanup",
  "htpr-8861-agent-login-recovery",
  "htpr-8264-inbox-name-column",
  "htpr-5908-local-writing-assistance",
  "htpr-8255-kanban-cleanup",
  "htpr-7549-first-task-pointer",
  "htpr-7686-free-plan-copy",
  "htpr-7624-sealed-webhook-keys",
  "htpr-8829-ctrlj-plus-composer",
  "htpr-8991-right-column",
  "htpr-7037-shared-email-layout",
  "htpr-8261-chat-cleanup",
  "htpr-7919-allowance-percent",
  "htpr-6817-slack-app",
  "htpr-7982-cancelled-free",
  "htpr-8992-sticky-title",
  "htpr-9025-ai-box-outline",
  "htpr-7529-mcp-act-as-agent",
  "htpr-8716-quick-entry-focus",
  "htpr-8042-amoled-chat-border",
  "htpr-8035-sidebar-new-task",
  "htpr-7764-chat-running",
  "htpr-7763-ctrl-tab-session-switch",
  "htpr-8096-ctrl-o-ticket-titles",
  "htpr-6934-server-first-screen",
  "htpr-5913-consistent-comment-shortcuts",
  "htpr-6160-inbox-archive-cluster",
  "htpr-6157-new-task-auto-description",
  "htpr-6166-scoped-board-refetch",
  "htpr-6129-mobile-agent-chat-viewport",
  "htpr-6059-lazy-emoji-list",
  "htpr-6322-agent-chat-parked-reply",
  "htpr-6447-my-tasks-filter-parity",
  "hyfa-43-factory-owner-preview",
  "htpr-6072-shallow-board-switch",
  "htpr-6254-heic-heif-attachments",
  "htpr-6236-core-actions-smoke",
  "htpr-6035-agent-chat-skills",
  "yper4-123-board-check",
  "yper4-160-flag-pages",
  "htpr-6091-feature-flags",
  "htpr-7727-plain-yes-flag-approval",
  "htpr-6133-feature-flag-details",
  "htpr-9028-inline-creation-screenshots",
  "htpr-6176-flag-ticket-title",
  "htpr-9002-ctrl-j-new-task",
  "htpr-6179-flag-sort-filter",
  "htpr-7681-agent-team-openai-default",
  "htpr-6191-flag-ship-date-clusters",
  "htpr-7634-openai-only-default",
  "htpr-7575-phone-chat-delete",
  "htpr-6193-flag-removal-countdown",
  "htpr-6371-mobile-search",
  "htpr-7755-bulk-preview-confirmation",
  "htpr-7684-desktop-ai-chat-bearer",
  "htpr-6800-flag-ticket-id",
  "htpr-8961-selection-bar-button",
  "htpr-6653-admin-team-comp",
  "htpr-9066-bulk-archive",
  "htpr-8055-floating-elevation",
  "htpr-7905-agent-webhook-auth-header",
  "htpr-6118-comment-reactions-api",
  "htpr-8973-table-sort-columns",
  "htpr-8929-column-select-all",
  "htpr-6123-add-typescript-agent-sdk",
  "htpr-9054-remove-agent-chip-under-title",
  "htpr-6124-agent-dev-loop",
  "htpr-7799-project-entry",
  "htpr-6348-agent-access-delegation",
  "htpr-8048-agent-sessions",
  "htpr-6473-get-agent",
  "htpr-8972-table-group-fold",
  "htpr-6530-mcp-list-query",
  "htpr-8737-bulk-move-board",
  "htpr-6531-deferred-mcp-tools",
  "htpr-7788-team-ai-breakdown",
  "htpr-6532-stateless-mcp",
  "htpr-7855-direct-prompt-cache",
  "htpr-6268-agent-visibility",
  "htpr-6906-autocap-undo",
  "htpr-6320-ai-observability",
  "htpr-8630-table-group-by-tag",
  "htpr-6673-capture-user-signed-up-in-posthog",
  "htpr-7550-connect-overlay",
  "htpr-7076-prompt-cache",
  "htpr-7269-signup-identity-link",
  "htpr-9026-card-people",
  "htpr-7509-agent-role-screen",
  "htpr-7273-column-events",
  "htpr-7278-memory-only-tracking",
  "htpr-7284-activation-completed",
  "htpr-7367-server-description-first",
  "htpr-7133-mcp-ratelimit-fast",
  "htpr-8975-ctrl-j-write-with-ai",
  "htpr-6456-my-tasks-table-columns",
  "htpr-8995-picker-auto",
  "htpr-7730-deepseek-flash-fast",
  "htpr-7315-unread-ticket-opens-top",
  "htpr-6312-my-tasks-priority-filter",
  "htpr-7052-chat-names",
  "htpr-6457-my-tasks-scopes",
  "htpr-8265-task-shortcuts-writer-model",
  "htpr-8974-table-group-modes",
  "htpr-6459-my-tasks-overdue-badges",
  "htpr-9029-sticky-splits",
  "htpr-6460-my-tasks-quick-add",
  "htpr-7574-owned-unattached-agents",
  "htpr-6461-my-tasks-snooze",
  "htpr-7577-add-existing-agent",
  "htpr-6938-my-tasks-icon-controls",
  "htpr-4857-add-to-slack",
  "htpr-8216-agent-task-share",
  "htpr-7871-ctrlk-ellipsis",
  "htpr-7923-unlimited-free-tickets",
  "htpr-8964-remove-person-hover",
  "htpr-7852-internal-team-saved-plan",
  "htpr-8963-sidebar-sections",
  "htpr-7924-free-storage-2gb",
  "htpr-7938-fourteen-day-trial",
  "htpr-8100-no-paid-fallback",
  "htpr-7734-agent-chat-context",
  "htpr-7289-resume-signup-provisioning",
  "htpr-8171-hide-tags",
]);
const RETIRED_CLIENT_FEATURE_FLAGS = {
  "htpr-7190-mcp-resource-host": true,
  "htpr-7390-mcp-handshake-feedback": true,
  "htpr-8200-blocker-list": true,
  "htpr-8453-unknown-tool-hint": true,
  "htpr-7118-mcp-agent-create": true,
  "htpr-7220-legacy-sse-keepalive": true,
  "htpr-7179-agent-team-bound": true,
  "htpr-7691-idempotent-archive": true,
  "htpr-7761-chat-image-urls": true,
  "htpr-7074-phone-workspace-width": true,
  "htpr-8435-page-export-tables": true,
  "htpr-8977-indexed-ticket-lookup": true,
  "htpr-8977-materialized-ticket-lookup": true,
  "htpr-9015-search-lookups": true,
  "htpr-8971-card-settings": true,
  "htpr-8970-calm-cards": true,
  "htpr-3533-google-calendar": true,
  "htpr-7363-chat-task-writer": true,
  "htpr-8951-board-github-repos": true,
  "htpr-7854-ai-thinking-opt-in": true,
  "htpr-7758-progressive-chat-create": true,
  "htpr-8262-agent-lane-collapse": true,
  "htpr-7915-auto-model": true,
  "htpr-8084-cross-team-agents": true,
  "htpr-8215-agent-archive-delete": true,
  "htpr-8101-vercel-budget-alerts": true,
  "htpr-7699-desktop-cli-token": true,
  "htpr-8846-agent-lane-on-readable-board": true,
  "htpr-8263-full-screen-chat-cleanup": true,
  "htpr-8861-agent-login-recovery": true,
  "htpr-8264-inbox-name-column": true,
  "htpr-5908-local-writing-assistance": true,
  "htpr-8255-kanban-cleanup": true,
  "htpr-7549-first-task-pointer": true,
  "htpr-7686-free-plan-copy": true,
  "htpr-7624-sealed-webhook-keys": true,
  "htpr-8829-ctrlj-plus-composer": true,
  "htpr-8991-right-column": true,
  "htpr-7037-shared-email-layout": true,
  "htpr-8261-chat-cleanup": true,
  "htpr-7919-allowance-percent": true,
  "htpr-6817-slack-app": true,
  "htpr-7982-cancelled-free": true,
  "htpr-8992-sticky-title": true,
  "htpr-9025-ai-box-outline": true,
  "htpr-7529-mcp-act-as-agent": true,
  "htpr-8716-quick-entry-focus": true,
  "htpr-8042-amoled-chat-border": true,
  "htpr-8035-sidebar-new-task": true,
  "htpr-7764-chat-running": true,
  "htpr-7763-ctrl-tab-session-switch": true,
  "htpr-8096-ctrl-o-ticket-titles": true,
  "htpr-5913-consistent-comment-shortcuts": true,
  "htpr-6091-feature-flags": true,
  "htpr-7727-plain-yes-flag-approval": true,
  "htpr-6133-feature-flag-details": true,
  "htpr-9028-inline-creation-screenshots": true,
  "htpr-6176-flag-ticket-title": true,
  "htpr-9002-ctrl-j-new-task": true,
  "htpr-6179-flag-sort-filter": true,
  "htpr-7681-agent-team-openai-default": true,
  "htpr-6191-flag-ship-date-clusters": true,
  "htpr-7634-openai-only-default": true,
  "htpr-7575-phone-chat-delete": true,
  "htpr-6193-flag-removal-countdown": true,
  "htpr-6371-mobile-search": true,
  "htpr-7755-bulk-preview-confirmation": true,
  "htpr-7684-desktop-ai-chat-bearer": true,
  "htpr-6800-flag-ticket-id": true,
  "htpr-8961-selection-bar-button": true,
  "htpr-6653-admin-team-comp": true,
  "htpr-9066-bulk-archive": true,
  "htpr-8055-floating-elevation": true,
  "htpr-7905-agent-webhook-auth-header": true,
  "htpr-6118-comment-reactions-api": true,
  "htpr-8973-table-sort-columns": true,
  "htpr-8929-column-select-all": true,
  "htpr-6123-add-typescript-agent-sdk": true,
  "htpr-9054-remove-agent-chip-under-title": true,
  "htpr-6124-agent-dev-loop": true,
  "htpr-7799-project-entry": true,
  "htpr-6348-agent-access-delegation": true,
  "htpr-8048-agent-sessions": true,
  "htpr-6473-get-agent": true,
  "htpr-8972-table-group-fold": true,
  "htpr-6530-mcp-list-query": true,
  "htpr-8737-bulk-move-board": true,
  "htpr-6531-deferred-mcp-tools": true,
  "htpr-7788-team-ai-breakdown": true,
  "htpr-6532-stateless-mcp": true,
  "htpr-7855-direct-prompt-cache": true,
  "htpr-6268-agent-visibility": true,
  "htpr-6906-autocap-undo": true,
  "htpr-6320-ai-observability": true,
  "htpr-8630-table-group-by-tag": true,
  "htpr-6673-capture-user-signed-up-in-posthog": true,
  "htpr-7550-connect-overlay": true,
  "htpr-9026-card-people": true,
  "htpr-7509-agent-role-screen": true,
  "htpr-6072-shallow-board-switch": true,
  "htpr-6254-heic-heif-attachments": true,
  "htpr-6035-agent-chat-skills": true,
  "htpr-6166-scoped-board-refetch": true,
  "htpr-6129-mobile-agent-chat-viewport": true,
  "htpr-6059-lazy-emoji-list": true,
  "htpr-8975-ctrl-j-write-with-ai": true,
  "htpr-6456-my-tasks-table-columns": true,
  "htpr-8995-picker-auto": true,
  "htpr-7730-deepseek-flash-fast": true,
  "htpr-7315-unread-ticket-opens-top": true,
  "htpr-6312-my-tasks-priority-filter": true,
  "htpr-7052-chat-names": true,
  "htpr-6457-my-tasks-scopes": true,
  "htpr-8265-task-shortcuts-writer-model": true,
  "htpr-8974-table-group-modes": true,
  "htpr-6459-my-tasks-overdue-badges": true,
  "htpr-9029-sticky-splits": true,
  "htpr-6460-my-tasks-quick-add": true,
  "htpr-7574-owned-unattached-agents": true,
  "htpr-6461-my-tasks-snooze": true,
  "htpr-7577-add-existing-agent": true,
  "htpr-6938-my-tasks-icon-controls": true,
  "htpr-4857-add-to-slack": true,
  "htpr-8216-agent-task-share": true,
  "htpr-7871-ctrlk-ellipsis": true,
  "htpr-7923-unlimited-free-tickets": true,
  "htpr-8964-remove-person-hover": true,
  "htpr-7852-internal-team-saved-plan": true,
  "htpr-8963-sidebar-sections": true,
  "htpr-7924-free-storage-2gb": true,
  "htpr-7938-fourteen-day-trial": true,
  "htpr-8100-no-paid-fallback": true,
  "htpr-7734-agent-chat-context": true,
  "htpr-7289-resume-signup-provisioning": true,
  "htpr-8171-hide-tags": true,
} as const;

export const FEATURE_FLAG_KEYS = FEATURE_FLAG_DEFINITIONS.map(({ key }) => key);
export const FEATURE_FLAG_MODES = [
  "OWNER_ONLY",
  "OWNER_AND_QA",
  "EVERYONE",
  "OFF",
] as const;
export type FeatureFlagMode = PrismaFeatureFlagMode;

export class FeatureFlagInputError extends Error {}
export class FeatureFlagApprovalError extends Error {}

type FeatureFlagDatabase = {
  featureFlag: Pick<PrismaClient["featureFlag"], "findUnique">;
  user: Pick<PrismaClient["user"], "findUnique">;
};

async function matchesFeatureFlagIdentity(
  userId: number,
  identity: { userId: number; email: string },
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  if (userId !== identity.userId) return false;
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  return user?.email.trim().toLowerCase() === identity.email;
}

const isFeatureFlagOwnerUser = (
  userId: number,
  db: FeatureFlagDatabase = prisma,
) => matchesFeatureFlagIdentity(userId, FEATURE_FLAG_OWNER, db);

const isFeatureFlagQaUser = (
  userId: number,
  db: FeatureFlagDatabase = prisma,
) => matchesFeatureFlagIdentity(userId, FEATURE_FLAG_QA_USER, db);

export const isFeatureFlagOwnerUserId = isFeatureFlagOwnerUser;

export async function isOwnerOrQaUserId(
  userId: number,
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  return (await isFeatureFlagOwnerUser(userId, db)) || (await isFeatureFlagQaUser(userId, db));
}

export async function isFeatureFlagOwner(headers: Headers): Promise<boolean> {
  const { getSessionUser } = await import("@/lib/auth/getSessionUser");
  const session = await getSessionUser(headers);
  return session ? isFeatureFlagOwnerUser(session.userId) : false;
}


export type FeatureFlagRow = {
  key: string;
  kind?: FeatureFlagKind;
  related?: readonly string[];
  mode: FeatureFlagMode;
  updatedAt: Date | null;
  releasedAt: Date | null;
  keep: boolean;
  removalTaskId: number | null;
  shippedOn: string | null;
  description: string;
  ticketId: string | null;
  ticketUrl: string | null;
  ticketTitle: string | null;
  lastChange?: {
    oldMode: FeatureFlagMode | null;
    newMode: FeatureFlagMode;
    actorName: string;
    reason: string | null;
    createdAt: Date;
  } | null;
};

const FEATURE_FLAG_ROW_SELECT = {
  key: true,
  mode: true,
  updatedAt: true,
  releasedAt: true,
  keep: true,
  removalTaskId: true,
} as const;

export const FEATURE_FLAG_TICKET_PROJECT_ID = 15;
export const FEATURE_FLAG_MODE_LOCK_NAMESPACE = 6193;
const FEATURE_FLAG_TICKET_BASE = "https://app.hypertask.ai/detail/project-15";
export const FEATURE_FLAG_ADMIN_URL = "https://app.hypertask.ai/admin/flags";
const LEGACY_FEATURE_FLAG_DESCRIPTION =
  "This older feature flag has no description in this version of the app.";
const FEATURE_FLAG_KEY_TICKET_NUMBER = /^htpr-([1-9]\d*)-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function withFeatureFlagMetadata(
  row: Pick<FeatureFlagRow, "key" | "mode" | "updatedAt" | "releasedAt" | "keep" | "removalTaskId">,
  ticketTitleByNumber: Map<number, string>,
): FeatureFlagRow {
  const definition: FeatureFlagDefinition | undefined = FEATURE_FLAG_DEFINITIONS.find(({ key }) => key === row.key);
  const ticketNumber = FEATURE_FLAG_KEY_TICKET_NUMBER.exec(row.key)?.[1];
  return {
    ...row,
    kind: definition?.kind ?? "feature",
    related: definition?.related ? [...(definition.related ?? [])] : undefined,
    description: definition?.description ?? LEGACY_FEATURE_FLAG_DESCRIPTION,
    shippedOn: definition?.shippedOn ?? null,
    ticketId: ticketNumber ? `HTPR-${ticketNumber}` : null,
    ticketUrl: ticketNumber ? `${FEATURE_FLAG_TICKET_BASE}/${ticketNumber}` : null,
    ticketTitle: ticketNumber ? (ticketTitleByNumber.get(Number(ticketNumber)) ?? null) : null,
  };
}

async function loadFeatureFlagTicketTitles(keys: readonly string[], principal?: { userId: number; agentId?: string | null; teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null }): Promise<Map<number, string>> {
  const ticketNumbers = keys
    .map((key) => FEATURE_FLAG_KEY_TICKET_NUMBER.exec(key)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number);
  if (ticketNumbers.length === 0) return new Map();
  const project = principal && (principal.agentId || principal.teamScope != null)
    ? (await import("@/utils/controllers/projects/getAllIncludes")).projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope)
    : undefined;
  const tickets = await prisma.task.findMany({
    where: { projectId: FEATURE_FLAG_TICKET_PROJECT_ID, uniqueIndex: { in: ticketNumbers }, ...(project ? { project } : {}) },
    select: { uniqueIndex: true, title: true },
  });
  if (tickets.length && principal?.agentId) {
    const { recordAgentBoardScopeMiss } = await import("@/lib/auth/agentScope");
    recordAgentBoardScopeMiss(FEATURE_FLAG_TICKET_PROJECT_ID, "read");
  }
  return new Map(tickets.map((ticket) => [ticket.uniqueIndex, ticket.title]));
}

export function featureFlagModeEnabled(
  mode: FeatureFlagMode,
  isOwner: boolean,
  isQa: boolean,
): boolean {
  if (mode === "EVERYONE") return true;
  if (mode === "OWNER_AND_QA") return isOwner || isQa;
  if (mode === "OWNER_ONLY") return isOwner;
  return false;
}

const DEFAULT_FEATURE_FLAG_MODE: FeatureFlagMode = "OWNER_AND_QA";
const DEFAULT_BUGFIX_FLAG_MODE: FeatureFlagMode = "EVERYONE";

export function defaultFeatureFlagMode(key: string): FeatureFlagMode {
  const definition: FeatureFlagDefinition | undefined = FEATURE_FLAG_DEFINITIONS.find(({ key: declaredKey }) => declaredKey === key);
  return definition?.defaultMode ?? (definition?.kind === "bugfix"
    ? DEFAULT_BUGFIX_FLAG_MODE
    : DEFAULT_FEATURE_FLAG_MODE);
}

const FLAG_SNAPSHOT_PREFIX = "gz:";

export async function encodeFlagSnapshot(snapshot: Array<number | RawFlagMode>): Promise<string> {
  const { gzipSync } = await import("node:zlib");
  return FLAG_SNAPSHOT_PREFIX + gzipSync(JSON.stringify(snapshot)).toString("base64");
}

async function decodeFlagSnapshot(raw: string): Promise<unknown> {
  if (!raw.startsWith(FLAG_SNAPSHOT_PREFIX)) return JSON.parse(raw);
  const { gunzipSync } = await import("node:zlib");
  const compressed = Buffer.from(raw.slice(FLAG_SNAPSHOT_PREFIX.length), "base64");
  return JSON.parse(gunzipSync(compressed).toString("utf8"));
}

const flagModeLookups = new Map<"agent" | "cli" | "human", { generation: number; promise: Promise<RawFlagMode[] | null> }>();

async function loadRawFlagModes(): Promise<RawFlagMode[] | null> {
  const {
    FLAG_MODE_CACHE_KEY,
    FLAG_MODE_GENERATION_KEY,
    FLAG_MODE_WRITERS_KEY,
    FLAG_SNAPSHOT_MAX_AGE_MS,
    flagCacheCommand,
    flagCacheGeneration,
    flagCacheSkipsUpstash,
    flagModeScope,
    readProcessFlagCache,
    storeProcessFlagCache,
  } = await import("@/lib/flags/modeCache");
  const cachedProcess = readProcessFlagCache();
  if (cachedProcess) return cachedProcess;
  if (!process.env.REDIS_URL) return null;
  const audience = flagModeScope.getStore()?.audience ?? "human";
  const processGeneration = flagCacheGeneration();
  const pending = flagModeLookups.get(audience);
  if (pending?.generation === processGeneration) return pending.promise;
  const startedAt = Date.now();
  const read = async (): Promise<RawFlagMode[] | null> => {
    try {
      if (flagCacheSkipsUpstash(audience)) {
        const rows = await prisma.featureFlag.findMany({ select: { key: true, mode: true } });
        const mode = rows.find(({ key }) => key === HTPR_7042_NEON_WORK_AVOIDANCE_FLAG)?.mode
          ?? defaultFeatureFlagMode(HTPR_7042_NEON_WORK_AVOIDANCE_FLAG);
        if (mode !== "EVERYONE") return null;
        return storeProcessFlagCache(rows, startedAt, processGeneration) ? rows : null;
      }
      const redis = await flagCacheCommand(import("@/lib/redis").then(({ getRedis }) => getRedis()));
      const [writers, generation, cached] = await flagCacheCommand(redis.mget(
        FLAG_MODE_WRITERS_KEY, FLAG_MODE_GENERATION_KEY, FLAG_MODE_CACHE_KEY,
      ));
      if (writers && writers !== "0") return null;
      let rows: RawFlagMode[];
      if (cached) {
        const snapshot: unknown = await decodeFlagSnapshot(cached);
        if (!Array.isArray(snapshot) || typeof snapshot[0] !== "number"
          || snapshot[0] > startedAt || snapshot[0] + FLAG_SNAPSHOT_MAX_AGE_MS <= Date.now()) return null;
        rows = snapshot.slice(1);
        if (!rows.every((row) => typeof row?.key === "string" && FEATURE_FLAG_MODES.includes(row.mode))) return null;
        return storeProcessFlagCache(rows, snapshot[0], processGeneration) ? rows : null;
      }
      rows = await prisma.featureFlag.findMany({ select: { key: true, mode: true } });
      const mode = rows.find(({ key }) => key === HTPR_7042_NEON_WORK_AVOIDANCE_FLAG)?.mode
        ?? defaultFeatureFlagMode(HTPR_7042_NEON_WORK_AVOIDANCE_FLAG);
      if (mode !== "EVERYONE") return null;
      const filled = await flagCacheCommand(redis.eval(`
        if (redis.call('GET', KEYS[1]) or '0') == '0'
          and (redis.call('GET', KEYS[2]) or '0') == ARGV[1] then
          return redis.call('SET', KEYS[3], ARGV[2], 'EX', 30)
        end
        return 0
      `, 3, FLAG_MODE_WRITERS_KEY, FLAG_MODE_GENERATION_KEY, FLAG_MODE_CACHE_KEY,
      generation ?? "0", await encodeFlagSnapshot([startedAt, ...rows]))).catch(() => undefined);
      if (filled === 0) return null;
      return storeProcessFlagCache(rows, startedAt, processGeneration) ? rows : null;
    } catch {
      return null;
    }
  };
  const promise = read().finally(() => {
    if (flagModeLookups.get(audience)?.generation === processGeneration) flagModeLookups.delete(audience);
  });
  flagModeLookups.set(audience, { generation: processGeneration, promise });
  return promise;
}

const requestFlagModes = cache(loadRawFlagModes);
async function rawFlagModes(): Promise<RawFlagMode[] | null> {
  if (!process.env.REDIS_URL) return null;
  const { flagModeScope } = await import("@/lib/flags/modeCache");
  const scope = flagModeScope.getStore();
  return scope ? (scope.modes ??= loadRawFlagModes()) : requestFlagModes();
}


export async function featureFlagCandidateUserIds(
  key: string,
  db: FeatureFlagDatabase = prisma,
): Promise<number[] | null> {
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) return [];
  const modes = db === prisma ? await rawFlagModes() : null;
  const row = modes
    ? modes.find((row) => row.key === key)
    : await db.featureFlag.findUnique({ where: { key }, select: { mode: true } });
  const mode = row?.mode ?? defaultFeatureFlagMode(key);
  if (mode === "EVERYONE") return null;
  if (mode === "OFF") return [];
  return mode === "OWNER_AND_QA"
    ? [FEATURE_FLAG_OWNER_USER_ID, FEATURE_FLAG_QA_USER_ID]
    : [FEATURE_FLAG_OWNER_USER_ID];
}

export async function isFeatureEnabled(
  key: string,
  userId: number,
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) return false;
  const modes = db === prisma ? await rawFlagModes() : null;
  const row = modes
    ? modes.find((row) => row.key === key)
    : await db.featureFlag.findUnique({ where: { key }, select: { mode: true } });
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);
  if (!row && !declared) return false;
  const mode = row?.mode ?? defaultFeatureFlagMode(key);
  const includesOwner = mode === "OWNER_ONLY" || mode === "OWNER_AND_QA";
  return featureFlagModeEnabled(
    mode,
    includesOwner && (await isFeatureFlagOwnerUser(userId, db)),
    mode === "OWNER_AND_QA" && (await isFeatureFlagQaUser(userId, db)),
  );
}

export async function listFeatureFlagModes(
  options: { includeTicketTitles?: boolean; includeLastChange?: boolean; principal?: { userId: number; agentId?: string | null; teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null } } = {},
): Promise<FeatureFlagRow[]> {
  const stored = (
    await prisma.featureFlag.findMany({
      select: FEATURE_FLAG_ROW_SELECT,
      orderBy: { key: "asc" },
    })
  ).filter(({ key }) => !RETIRED_FEATURE_FLAG_KEYS.has(key));
  const ticketTitleByNumber = options.includeTicketTitles
    ? await loadFeatureFlagTicketTitles([
        ...new Set([...FEATURE_FLAG_KEYS, ...stored.map(({ key }) => key)]),
      ], options.principal)
    : new Map<number, string>();
  const byKey = new Map<string, FeatureFlagRow>(
    FEATURE_FLAG_KEYS.map((key) => [
      key,
      withFeatureFlagMetadata(
        { key, mode: defaultFeatureFlagMode(key), updatedAt: null, releasedAt: null, keep: false, removalTaskId: null },
        ticketTitleByNumber,
      ),
    ]),
  );
  stored.forEach((row) => byKey.set(row.key, withFeatureFlagMetadata(row, ticketTitleByNumber)));
  if (!options.includeLastChange) return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  const changes = await prisma.featureFlagChange.findMany({
    where: { key: { in: [...byKey.keys()] } },
    distinct: ["key"],
    orderBy: [{ key: "asc" }, { id: "desc" }],
    select: {
      key: true, oldMode: true, newMode: true, agentName: true, reason: true, createdAt: true,
      user: { select: { displayName: true, email: true } },
    },
  });
  const lastChangeByKey = new Map(changes.map(({ key, agentName, user, ...change }) => [
    key, { ...change, actorName: agentName ?? user.displayName ?? user.email },
  ]));
  return [...byKey.values()]
    .map((row) => ({ ...row, lastChange: lastChangeByKey.get(row.key) ?? null }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export async function featureFlagsForUser(
  userId: number,
): Promise<Record<string, boolean>> {
  const modes = await rawFlagModes();
  const rows = modes
    ? [...new Map([
        ...FEATURE_FLAG_KEYS.map((key) => [key, { key, mode: defaultFeatureFlagMode(key) }] as const),
        ...modes.filter(({ key }) => !RETIRED_FEATURE_FLAG_KEYS.has(key)).map((row) => [row.key, row] as const),
      ]).values()].sort((a, b) => a.key.localeCompare(b.key))
    : await listFeatureFlagModes();
  const isOwner = rows.some(
    (row) => row.mode === "OWNER_ONLY" || row.mode === "OWNER_AND_QA",
  )
    ? await isFeatureFlagOwnerUser(userId)
    : false;
  const isQa = rows.some((row) => row.mode === "OWNER_AND_QA")
    ? await isFeatureFlagQaUser(userId)
    : false;
  return {
    ...Object.fromEntries(
      rows.map((row) => [
        row.key,
        featureFlagModeEnabled(row.mode, isOwner, isQa),
      ]),
    ),
    ...RETIRED_CLIENT_FEATURE_FLAGS,
  };
}

export function validFeatureFlagKey(key: string): boolean {
  return key.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key);
}

export async function setFeatureFlagMode(
  key: string,
  mode: FeatureFlagMode,
  actor?: { userId: number; agentId?: string; agentName?: string; reason?: string; source: "page" | "api" },
  verify?: (tx: Prisma.TransactionClient) => Promise<void>,
  recordChange?: (tx: Prisma.TransactionClient, changeId: number) => Promise<void>,
): Promise<FeatureFlagRow> {
  if (!validFeatureFlagKey(key) || !FEATURE_FLAG_MODES.includes(mode)) {
    throw new FeatureFlagInputError("Invalid feature flag");
  }
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) {
    throw new FeatureFlagInputError("Unknown feature flag");
  }
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);

  const write = () => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        CAST(${FEATURE_FLAG_MODE_LOCK_NAMESPACE} AS integer),
        hashtext(${key})
      )
    `;
    await verify?.(tx);
    const stored = await tx.featureFlag.findUnique({
      where: { key },
      select: { key: true, mode: true, releasedAt: true },
    });
    if (!declared && !stored) throw new FeatureFlagInputError("Unknown feature flag");
    const change = actor && stored?.mode !== mode
      ? await tx.featureFlagChange.create({
          data: { key, oldMode: stored?.mode ?? null, newMode: mode, ...actor },
          select: {
            id: true, oldMode: true, newMode: true, reason: true, createdAt: true,
            user: { select: { displayName: true, email: true } },
          },
        })
      : null;

    if (change) await recordChange?.(tx, change.id);
    if (key === "htpr-7582-agent-access-request" && mode === "OFF") {
      await tx.logs.create({ data: { type: "Board", status: "Normal", LoggedById: actor?.userId ?? null, log: "agent_board_access_requests_disabled" } });
      const pending = await tx.agentBoardAccessRequest.findMany({ where: { status: "pending" } });
      for (const request of pending) {
        const cancelled = await tx.agentBoardAccessRequest.updateMany({
          where: { id: request.id, status: "pending" },
          data: { status: "cancelled", resolvedAt: new Date(), resolutionReason: "feature_disabled" },
        });
        if (cancelled.count !== 1) continue;
        await tx.logs.create({ data: { type: "Board", status: "Normal", LoggedById: actor?.userId ?? request.ownerUserIdAtRequest,
          log: JSON.stringify({ event: "agent_board_access_request", operation: "cancelled", outcome: "terminal", reason: "feature_disabled", requestId: request.id,
            agentId: request.agentIdAtRequest, ownerId: request.ownerUserIdAtRequest, projectId: request.projectIdAtRequest, credential: "flag_transition" }) } });
      }
    }


    const entersEveryone = mode === "EVERYONE" && (stored?.mode !== "EVERYONE" || !stored.releasedAt);
    const release = entersEveryone ? { releasedAt: new Date(), removalTaskId: null } : {};

    const row = await tx.featureFlag.upsert({
      where: { key },
      create: { key, mode, ...release },
      update: { mode, ...release },
      select: FEATURE_FLAG_ROW_SELECT,
    });
    return {
      ...row,
      lastChange: change ? {
        oldMode: change.oldMode,
        newMode: change.newMode,
        reason: change.reason,
        createdAt: change.createdAt,
        actorName: actor?.agentName ?? change.user.displayName ?? change.user.email,
      } : null,
    };
  }, key === "htpr-7582-agent-access-request" ? { isolationLevel: "Serializable" } : undefined);
  const row = await withFlagModeInvalidation(async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await write();
      } catch (error) {
        if (key !== "htpr-7582-agent-access-request" || attempt >= 3 ||
            !(typeof error === "object" && error !== null && "code" in error && error.code === "P2034")) throw error;
      }
    }
  });
  return withFeatureFlagMetadata(row, await loadFeatureFlagTicketTitles([key], actor));
}

export async function setFeatureFlagKeep(key: string, keep: boolean): Promise<FeatureFlagRow> {
  if (!validFeatureFlagKey(key)) throw new FeatureFlagInputError("Invalid feature flag");
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) throw new FeatureFlagInputError("Unknown feature flag");
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);
  const stored = await prisma.featureFlag.findUnique({ where: { key }, select: { key: true } });
  if (!declared && !stored) throw new FeatureFlagInputError("Unknown feature flag");

  const [row, ticketTitleByNumber] = await Promise.all([
    withFlagModeInvalidation(() => prisma.featureFlag.upsert({
      where: { key },
      create: { key, mode: defaultFeatureFlagMode(key), keep },
      update: { keep },
      select: FEATURE_FLAG_ROW_SELECT,
    })),
    loadFeatureFlagTicketTitles([key]),
  ]);
  return withFeatureFlagMetadata(row, ticketTitleByNumber);
}
