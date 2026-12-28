import { PAID_TEAM_AI_ALLOWANCE_USD } from "@/lib/aiAllowancePolicy";
import {
  INCLUDED_WITH_HYPERTASK_GATEWAY_TAG,
  SYSTEM_AI_FEATURES,
} from "@/lib/aiUsageClassification";
import type { TeamId, UserId } from "@/lib/ids";

export type GatewayTeamUsage = {
  cachedInputTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  requestCount: number;
  totalCost: number;
};

export type GatewayModelUsage = {
  model: string;
  totalCost: number;
};

export type GatewayUserTagUsage = {
  totalCost: number;
  userId: UserId | number;
};

export type GatewayMemberUsage = {
  displayName: string;
  sharePct: number;
  userId: UserId | number | null;
};

export type PersonalTeamUsage = {
  memberCount: number;
  memberUsage?: GatewayMemberUsage[];
  userSharePct: number;
};

export const TEAM_AI_BUDGET_USD = PAID_TEAM_AI_ALLOWANCE_USD;

export const GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";
const GATEWAY_REQUEST_TIMEOUT_MS = 10_000;

export type DisplayModelUsage = {
  label: string;
  onYourKey: boolean;
  pct: number | null;
};

export type DirectByokModelUsage = {
  model: string;
  provider: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const finiteNumber = (value: unknown, field: string) => {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed)) {
    throw new Error(`Invalid AI Gateway ${field}`);
  }
  return parsed;
};

const nonNegativeNumber = (value: unknown, field: string) => {
  const parsed = finiteNumber(value, field);
  if (parsed < 0) throw new Error(`Invalid AI Gateway ${field}`);
  return parsed;
};

const addGatewayNumber = (total: number, value: unknown, field: string) => {
  const sum = total + nonNegativeNumber(value, field);
  if (!Number.isFinite(sum)) throw new Error(`Invalid AI Gateway ${field}`);
  return sum;
};

const addGatewayCount = (total: number, value: unknown, field: string) => {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid AI Gateway ${field}`);
  }
  const sum = total + parsed;
  if (!Number.isSafeInteger(sum)) throw new Error(`Invalid AI Gateway ${field}`);
  return sum;
};

export const aggregateGatewayTeamUsage = (
  payload: unknown,
): GatewayTeamUsage => {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.results)) {
    throw new Error("Invalid AI Gateway report response");
  }

  return record.results.reduce<GatewayTeamUsage>(
    (total, value) => {
      const row = asRecord(value);
      if (!row) throw new Error("Invalid AI Gateway report row");

      return {
        cachedInputTokens:
          addGatewayCount(
            total.cachedInputTokens,
            row.cached_input_tokens ?? 0,
            "cached_input_tokens",
          ),
        inputTokens:
          addGatewayCount(total.inputTokens, row.input_tokens ?? 0, "input_tokens"),
        outputTokens:
          addGatewayCount(
            total.outputTokens,
            row.output_tokens ?? 0,
            "output_tokens",
          ),
        reasoningTokens:
          addGatewayCount(
            total.reasoningTokens,
            row.reasoning_tokens ?? 0,
            "reasoning_tokens",
          ),
        requestCount:
          addGatewayCount(
            total.requestCount,
            row.request_count ?? 0,
            "request_count",
          ),
        totalCost:
          addGatewayNumber(total.totalCost, row.total_cost ?? 0, "total_cost"),
      };
    },
    {
      cachedInputTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      requestCount: 0,
      totalCost: 0,
    },
  );
};

export const aggregateGatewayByModel = (
  payload: unknown,
): GatewayModelUsage[] => {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.results)) {
    throw new Error("Invalid AI Gateway report response");
  }

  const totals = new Map<string, number>();

  for (const value of record.results) {
    const row = asRecord(value);
    if (!row || typeof row.model !== "string" || !row.model.trim()) {
      throw new Error("Invalid AI Gateway model report row");
    }

    const model = row.model.trim();
    const totalCost = finiteNumber(row.total_cost ?? 0, "total_cost");
    totals.set(model, (totals.get(model) ?? 0) + totalCost);
  }

  return Array.from(totals, ([model, totalCost]) => ({
    model,
    totalCost,
  })).sort(
    (a, b) => b.totalCost - a.totalCost || a.model.localeCompare(b.model),
  );
};

export const aggregateGatewayByUserTag = (
  payload: unknown,
): GatewayUserTagUsage[] => {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.results)) {
    throw new Error("Invalid AI Gateway report response");
  }

  const totals = new Map<number, number>();

  for (const value of record.results) {
    const row = asRecord(value);
    if (!row || typeof row.tag !== "string") {
      throw new Error("Invalid AI Gateway tag report row");
    }

    const match = /^user:(\d+)$/.exec(row.tag.trim());
    if (!match) continue;

    const userId = Number(match[1]);
    const totalCost = finiteNumber(row.total_cost ?? 0, "total_cost");
    totals.set(userId, (totals.get(userId) ?? 0) + totalCost);
  }

  return Array.from(totals, ([userId, totalCost]) => ({
    totalCost,
    userId,
  })).sort((a, b) => b.totalCost - a.totalCost || a.userId - b.userId);
};

const aggregateGatewaySystemSpendParts = (payload: unknown) => {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.results)) {
    throw new Error("Invalid AI Gateway report response");
  }

  let markedSystemSpend = 0;
  let legacySystemSpend = 0;
  for (const value of record.results) {
    const row = asRecord(value);
    if (!row || typeof row.tag !== "string") {
      throw new Error("Invalid AI Gateway tag report row");
    }
    const totalCost = finiteNumber(row.total_cost ?? 0, "total_cost");
    const tag = row.tag.trim();
    if (tag === INCLUDED_WITH_HYPERTASK_GATEWAY_TAG) {
      markedSystemSpend += totalCost;
    }
    if ((SYSTEM_AI_FEATURES as readonly string[]).includes(tag)) {
      legacySystemSpend += totalCost;
    }
  }

  return {
    legacyUserTaggedSpend: Math.max(
      legacySystemSpend - markedSystemSpend,
      0,
    ),
    systemSpend: Math.max(markedSystemSpend, legacySystemSpend, 0),
  };
};

export const aggregateGatewaySystemSpend = (payload: unknown): number =>
  aggregateGatewaySystemSpendParts(payload).systemSpend;

export const reconcileLegacySystemUserSpend = (
  rows: GatewayUserTagUsage[],
  legacySystemSpend: number,
): GatewayUserTagUsage[] => {
  const taggedSpend = rows.reduce(
    (total, row) => total + Math.max(row.totalCost, 0),
    0,
  );
  if (taggedSpend <= 0 || legacySystemSpend <= 0) return rows;

  const retainedShare =
    Math.max(taggedSpend - legacySystemSpend, 0) / taggedSpend;
  return rows.map((row) => ({
    ...row,
    totalCost: Math.max(row.totalCost, 0) * retainedShare,
  }));
};

export const buildGatewayMemberSpendRows = (
  members: Array<{ displayName: string; userId: UserId | number }>,
  tagPayload: unknown,
  teamSpendUsd: number,
): Array<{ label: string; value: number }> => {
  const systemSpend = aggregateGatewaySystemSpendParts(tagPayload);
  const spendByUserId = new Map(
    reconcileLegacySystemUserSpend(
      aggregateGatewayByUserTag(tagPayload),
      systemSpend.legacyUserTaggedSpend,
    ).map((row) => [row.userId, Math.max(row.totalCost, 0)]),
  );
  const rows = members.map((member) => ({
    label: member.displayName,
    value: spendByUserId.get(member.userId) ?? 0,
  }));
  const attributedSpend = rows.reduce((total, row) => total + row.value, 0);
  const remainder = Math.max(teamSpendUsd - attributedSpend, 0);
  if (remainder > 0) rows.push({ label: "Other / agents", value: remainder });
  return rows;
};

export const buildGatewayMemberUsage = (
  members: Array<{ displayName: string; userId: UserId | number }>,
  userTagUsage: GatewayUserTagUsage[],
  teamSpendUsd: number,
  shareUsd: number,
): GatewayMemberUsage[] => {
  const spendByUserId = new Map(
    userTagUsage.map((row) => [row.userId, Math.max(row.totalCost, 0)]),
  );
  const knownMemberSpend = members.reduce(
    (total, member) => total + (spendByUserId.get(member.userId) ?? 0),
    0,
  );
  const usage: Array<{
    displayName: string;
    spendUsd: number;
    userId: UserId | number | null;
  }> = members.map((member) => ({
    displayName: member.displayName,
    spendUsd: spendByUserId.get(member.userId) ?? 0,
    userId: member.userId,
  }));
  const unattributedSpendUsd = Math.max(teamSpendUsd - knownMemberSpend, 0);
  if (unattributedSpendUsd > 0) {
    usage.push({
      displayName: "Other / agents",
      spendUsd: unattributedSpendUsd,
      userId: null,
    });
  }

  return usage
    .sort(
      (a, b) =>
        b.spendUsd - a.spendUsd || a.displayName.localeCompare(b.displayName),
    )
    .map(({ displayName, spendUsd, userId }) => ({
      displayName,
      sharePct:
        shareUsd > 0 ? Math.ceil((Math.max(spendUsd, 0) / shareUsd) * 100) : 0,
      userId,
    }));
};

export const gatewayBillingPeriodRange = (now = new Date()) => ({
  endDate: now.toISOString().slice(0, 10),
  startDate: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(
    2,
    "0",
  )}-01`,
});

const PERSONAL_USAGE_REPORT_MAX_BYTES = 8 * 1024 * 1024;

type GatewayGetOptions = {
  maxBytes: number;
};

const readBoundedGatewayBody = async (
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
) => {
  if (!response.body) return new ArrayBuffer(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const cancelOnAbort = () => {
    void reader.cancel().catch((error: unknown) => {
      console.warn("[settings/ai-usage] gateway response cancel failed", error instanceof Error ? error.name : "unknown");
      return undefined;
    });
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  if (signal.aborted) {
    await reader.cancel().catch((error: unknown) => {
      console.warn("[settings/ai-usage] gateway response cancel failed", error instanceof Error ? error.name : "unknown");
      return undefined;
    });
    throw new Error("AI Gateway request aborted");
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      const nextTotalBytes = totalBytes + value.byteLength;
      if (nextTotalBytes > maxBytes) {
        await reader.cancel().catch((error: unknown) => {
          console.warn("[settings/ai-usage] gateway response cancel failed", error instanceof Error ? error.name : "unknown");
          return undefined;
        });
        throw new Error("AI Gateway response is too large");
      }
      chunks.push(value);
      totalBytes = nextTotalBytes;
    }
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
  }

  if (signal.aborted) {
    throw new Error("AI Gateway request aborted");
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

export const gatewayGet = async (
  path: string,
  apiKey: string,
  options: GatewayGetOptions = { maxBytes: PERSONAL_USAGE_REPORT_MAX_BYTES },
) => {
  const { maxBytes } = options;
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    maxBytes > PERSONAL_USAGE_REPORT_MAX_BYTES
  ) {
    throw new Error("Invalid AI Gateway response size limit");
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    GATEWAY_REQUEST_TIMEOUT_MS,
  );
  try {
    const response = await fetch(`${GATEWAY_BASE_URL}${path}`, {
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
    });

    const body = await readBoundedGatewayBody(
      response,
      maxBytes,
      controller.signal,
    );
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    return new Response(
      response.status === 204 || response.status === 205 ? null : body,
      {
        headers,
        status: response.status,
        statusText: response.statusText,
      },
    );
  } finally {
    clearTimeout(timeout);
  }
};

export const computePersonalTeamSharePct = async ({
  allowanceUsd = TEAM_AI_BUDGET_USD,
  gatewayKey,
  includeSystemUsage = false,
  memberIds,
  members,
  teamId,
  userId,
}: {
  allowanceUsd?: number;
  gatewayKey: string | null;
  includeSystemUsage?: boolean;
  memberIds: number[];
  members?: Array<{ displayName: string; userId: UserId | number }>;
  teamId: TeamId | string;
  userId: UserId | number;
}): Promise<PersonalTeamUsage> => {
  const memberCount = Math.max(new Set(memberIds).size, 1);
  const shareUsd = allowanceUsd / memberCount;

  const responseForSpend = (
    userTagUsage: GatewayUserTagUsage[],
    teamSpendUsd: number,
  ): PersonalTeamUsage => {
    const spendByUserId = new Map(
      userTagUsage.map((row) => [row.userId, Math.max(row.totalCost, 0)]),
    );
    const userSpendUsd = spendByUserId.get(userId) ?? 0;

    return {
      memberCount,
      ...(members
        ? {
            memberUsage: buildGatewayMemberUsage(
              members,
              userTagUsage,
              teamSpendUsd,
              shareUsd,
            ),
          }
        : {}),
      userSharePct:
        shareUsd > 0
          ? Math.ceil((Math.max(userSpendUsd, 0) / shareUsd) * 100)
          : 0,
    };
  };

  if (!gatewayKey) return responseForSpend([], 0);

  const { endDate, startDate } = gatewayBillingPeriodRange();
  const baseReportParams = {
    end_date: endDate,
    start_date: startDate,
    tags: `team:${teamId}`,
  };
  const tagReportParams = new URLSearchParams({
    ...baseReportParams,
    group_by: "tag",
  });

  try {
    if (!members) {
      const tagOnlyResponse = await gatewayGet(
        `/report?${tagReportParams.toString()}`,
        gatewayKey,
        { maxBytes: PERSONAL_USAGE_REPORT_MAX_BYTES },
      );
      if (!tagOnlyResponse.ok) {
        throw new Error(`AI Gateway report returned ${tagOnlyResponse.status}`);
      }
      const tagPayload = await tagOnlyResponse.json();
      const systemSpend = aggregateGatewaySystemSpendParts(tagPayload);
      return responseForSpend(
        includeSystemUsage ? aggregateGatewayByUserTag(tagPayload) : reconcileLegacySystemUserSpend(
          aggregateGatewayByUserTag(tagPayload),
          systemSpend.legacyUserTaggedSpend,
        ),
        0,
      );
    }

    const teamReportParams = new URLSearchParams({
      ...baseReportParams,
      group_by: "day",
    });
    const [teamReportResponse, tagReportResponse] = await Promise.all([
      gatewayGet(`/report?${teamReportParams.toString()}`, gatewayKey, {
        maxBytes: PERSONAL_USAGE_REPORT_MAX_BYTES,
      }),
      gatewayGet(`/report?${tagReportParams.toString()}`, gatewayKey, {
        maxBytes: PERSONAL_USAGE_REPORT_MAX_BYTES,
      }),
    ]);
    if (!teamReportResponse.ok || !tagReportResponse.ok) {
      throw new Error(
        `AI Gateway report returned ${teamReportResponse.status}/${tagReportResponse.status}`,
      );
    }

    const [teamPayload, tagPayload] = await Promise.all([
      teamReportResponse.json(),
      tagReportResponse.json(),
    ]);
    const systemSpend = aggregateGatewaySystemSpendParts(tagPayload);
    const teamSpendUsd = Math.max(
      aggregateGatewayTeamUsage(teamPayload).totalCost - (includeSystemUsage ? 0 : systemSpend.systemSpend),
      0,
    );

    return responseForSpend(
      includeSystemUsage ? aggregateGatewayByUserTag(tagPayload) : reconcileLegacySystemUserSpend(
        aggregateGatewayByUserTag(tagPayload),
        systemSpend.legacyUserTaggedSpend,
      ),
      teamSpendUsd,
    );
  } catch (error) {
    console.error("[ai-usage] Error loading personal AI usage", { teamId, error });
    return responseForSpend([], 0);
  }
};

const displayModelLabel = (model: string) => {
  const providerSeparator = model.indexOf("/");
  return providerSeparator >= 0 ? model.slice(providerSeparator + 1) : model;
};

export function buildDisplayModelUsage(
  gatewayRows: GatewayModelUsage[],
  directByokModels: Array<string | DirectByokModelUsage>,
  limit = 6,
): DisplayModelUsage[] {
  const directLabels = new Set(
    directByokModels.map((row) =>
      typeof row === "string"
        ? displayModelLabel(row)
        : row.provider === "byok:custom"
          ? row.model
          : displayModelLabel(row.model),
    ),
  );
  const positiveGatewayRows = gatewayRows.filter((row) => row.totalCost > 0);
  const totalCost = positiveGatewayRows.reduce(
    (sum, row) => sum + row.totalCost,
    0,
  );
  const rows = new Map<string, DisplayModelUsage>();

  for (const row of positiveGatewayRows.slice(0, limit)) {
    const label = displayModelLabel(row.model);
    rows.set(label, {
      label,
      onYourKey: directLabels.has(label),
      pct: totalCost > 0 ? Math.round((row.totalCost / totalCost) * 100) : null,
    });
  }

  const remainderCost = positiveGatewayRows
    .slice(limit)
    .reduce((sum, row) => sum + row.totalCost, 0);
  if (remainderCost > 0) {
    rows.set("Others", {
      label: "Others",
      onYourKey: false,
      pct: Math.round((remainderCost / totalCost) * 100),
    });
  }

  for (const label of directLabels) {
    rows.set(label, {
      label,
      onYourKey: true,
      pct: rows.get(label)?.pct ?? null,
    });
  }

  return Array.from(rows.values());
}
