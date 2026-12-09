import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { forcedTeamKeyPauseMessage } from "@/lib/ai/forcedTeamKey";
import {
  gatewayFundingSourceForApiKey,
  isVercelAiGatewayKey,
  registerManagedGatewayKey,
  type AiModelCredential,
  type GatewayFundingSource,
} from "@/app/api/ai/_lib/modelProvider";
import {
  getAiModelDefinition,
  getAiProviderInfo,
  type TAiModelKey,
} from "@/lib/aiModelOptions";
import type { TByokProviderKey } from "@/lib/aiProviders";

export type ByokProviderFlag = {
  provider?: string | null;
  enabled?: boolean | null;
  ciphertext?: string | null;
};

export type ByokLookupContext = {
  teamId?: unknown;
  trustedTeamId?: unknown;
  projectId?: number | null;
  userId?: number | null;
  agentId?: string | null;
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

export async function resolveLookupTeamId(lookup?: ByokLookupContext) {
  let teamId: string | null = null;
  const projectId = lookup?.projectId;

  if (projectId != null) {
    const userId = lookup?.userId;
    if (!userId) return undefined;

    const project = await prisma.project.findFirst({
      where: {
        id: projectId,
        status: "Normal",
        ...getProjectWhere(userId, lookup?.agentId, lookup?.teamScope),
      },
      select: { teamId: true },
    });
    teamId = project?.teamId ?? null;
    if (!teamId) {
      if (lookup?.teamScope != null) throw new Error("Project not found or access denied");
      return undefined;
    }
  } else if (lookup?.trustedTeamId != null) {
    teamId = normalizeTeamId(lookup.trustedTeamId);
  } else {
    teamId = normalizeTeamId(lookup?.teamId);
    const userId = lookup?.userId;
    if (!teamId || !userId) return null;
    const accessibleTeam = await prisma.team.findFirst({
      where: {
        id: teamId,
        OR: [
          { googleAccount: { userId } },
          { members: { some: { userId, status: "Accepted" } } },
        ],
      },
      select: { id: true },
    });
    teamId = accessibleTeam?.id ?? null;
  }

  if (lookup?.teamScope != null && teamId !== lookup.teamScope.teamId) throw new Error("Project not found or access denied");
  return teamId;
}

export function getSharedIncludedAllowanceGatewayKey(plan: string | undefined) {
  if (plan !== "Free" && plan !== "BYOK") return undefined;

  const sharedGatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  return isVercelAiGatewayKey(sharedGatewayKey)
    ? sharedGatewayKey
    : undefined;
}

export type TeamGatewayFunding = {
  apiKey: string;
  source: GatewayFundingSource;
  managedKeyId?: string;
  managedKeyUpdatedAt?: string;
};

export function managedFunding(apiKey: string): TeamGatewayFunding {
  registerManagedGatewayKey(apiKey);
  return { apiKey, source: "managed" };
}

export async function resolveAiFallbackCredential(
  loadCredential: () => Promise<AiModelCredential | undefined>,
  originalError: unknown,
): Promise<AiModelCredential | undefined> {
  try {
    return await loadCredential();
  } catch {
    throw originalError;
  }
}

export class ForcedTeamKeyError extends Error {
  constructor(provider: TByokProviderKey) {
    super(forcedTeamKeyPauseMessage(provider));
    this.name = "ForcedTeamKeyError";
  }
}

export type ForcedTeamKey = { provider: TByokProviderKey; apiKey: string };

export function forcedServesProvider(forced: ForcedTeamKey, provider: TByokProviderKey) {
  if (!forced.apiKey) return false;
  if (forced.provider === provider) return true;
  return forced.provider === "gateway"
    && isVercelAiGatewayKey(forced.apiKey)
    && provider !== "custom"
    && provider !== "baseten";
}

export function modelByokProvider(option: { modelKey: string; source?: string }) {
  if (option.source === "custom" || option.modelKey === "custom") return "custom" as const;
  const definition = getAiModelDefinition(option.modelKey as TAiModelKey);
  if (!definition || definition.provider === "custom") return null;
  return getAiProviderInfo(definition.provider)?.byokKey ?? null;
}

export const LEGACY_GATEWAY_PROVIDERS = ["gateway", "openai", "claude"] as const;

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

export function isOurGatewayKey(apiKey: unknown): boolean {
  const normalized = typeof apiKey === "string" ? apiKey.trim() : "";
  return Boolean(normalized) && (
    normalized === process.env.AI_GATEWAY_API_KEY?.trim() || normalized === process.env.DEMO_AI_GATEWAY_API_KEY?.trim() ||
    normalized === process.env.TURBOPUFFER_EMBEDDINGS_API_KEY?.trim() || gatewayFundingSourceForApiKey(normalized) === "managed" ||
    isPlatformManagedGatewayKey(normalized)
  );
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
