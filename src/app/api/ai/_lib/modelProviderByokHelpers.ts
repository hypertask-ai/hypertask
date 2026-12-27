import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import type { GatewayFundingSource } from "@/app/api/ai/_lib/modelProvider";
import type { TByokProviderKey } from "@/lib/aiProviders";
import { forcedTeamKeyPauseMessage } from "@/lib/ai/forcedTeamKey";

export type ByokProviderFlag = {
  provider?: string | null;
  enabled?: boolean | null;
  ciphertext?: string | null;
};

export type ByokLookupContext = {
  teamId?: unknown;
  trustedTeamId?: unknown;
  projectId?: ProjectId | number | null;
  userId?: UserId | number | null;
  agentId?: AgentId | string | null;
  teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null;
};

export function normalizeTeamId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

export type TeamGatewayFunding = {
  apiKey: string;
  source: GatewayFundingSource;
  managedKeyId?: string;
  managedKeyUpdatedAt?: string;
};

export class ForcedTeamKeyError extends Error {
  constructor(provider: TByokProviderKey) {
    super(forcedTeamKeyPauseMessage(provider));
    this.name = "ForcedTeamKeyError";
  }
}

export type ForcedTeamKey = { provider: TByokProviderKey; apiKey: string };

const PLATFORM_GATEWAY_ENV_NAMES = [
  "GATEWAY_KEY_HYPERTASK",
  "GATEWAY_KEY_INNE",
  "GATEWAY_KEY_VETSAK",
  "GATEWAY_KEY_BAYBELLA",
  "GATEWAY_KEY_RODRIGO",
  "GATEWAY_KEY_D2LAW",
  "GATEWAY_KEY_PERRY",
  "GATEWAY_KEY_PUROLOGIX",
  "GATEWAY_KEY_KVWULP",
  "GATEWAY_KEY_ALLOCATOR",
  "GATEWAY_KEY_VALENTIN",
] as const;

export function isPlatformManagedGatewayKey(apiKey: string): boolean {
  const normalized = apiKey.trim();
  if (!normalized.startsWith("vck_")) return false;
  return PLATFORM_GATEWAY_ENV_NAMES.some((name) => process.env[name]?.trim() === normalized);
}

export type GatewayKeyProvenance = { managedKeyId: string; managedKeyUpdatedAt: string };

export function provenanceFromRow(row: { id: string; updatedAt: Date }): GatewayKeyProvenance | undefined {
  if (!row.id || !row.updatedAt) return undefined;
  return { managedKeyId: row.id, managedKeyUpdatedAt: row.updatedAt.toISOString() };
}

export function withProvenance(
  funding: TeamGatewayFunding,
  provenance: GatewayKeyProvenance | undefined,
  includeProvenance: boolean | undefined,
): TeamGatewayFunding {
  return includeProvenance && provenance ? { ...funding, ...provenance } : funding;
}
