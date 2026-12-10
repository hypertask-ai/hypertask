import prisma from "@/lib/prisma";
import {
  isByokProviderRestrictedInGdprSafeMode,
  isGdprSafeModeEnabled,
  type TByokProviderKey,
} from "@/lib/aiProviders";
import { decryptByokSecret } from "@/lib/crypto/byokCipher";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { parseCustomEndpointConfig } from "@/lib/ai/customEndpoint";
import { MANAGED_TEAM_GATEWAY_PROVIDER } from "@/app/api/ai/_lib/managedGatewayKeys";
import { storePlanIdForProject } from "@/app/api/ai/_lib/planGate";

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

export async function resolveTeamByokSecret(
  provider: TByokProviderKey | typeof MANAGED_TEAM_GATEWAY_PROVIDER,
  lookup?: ByokLookupContext,
  options?: {
    includeDisabled?: boolean;
    onResolved?: (row: { id: string; updatedAt: Date; enabled: boolean; ciphertext: string | null }) => void;
  }
) {
  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return undefined;

  const row = await prisma.teamByokApiKey.findUnique({
    where: { teamId_provider: { teamId, provider } },
    select: {
      enabled: true,
      ciphertext: true,
      ...(options?.onResolved ? { id: true, updatedAt: true } : {}),
      team: { select: { aiProviderSettings: true } },
    },
  });

  if ((row?.enabled || options?.includeDisabled) && row?.ciphertext?.trim()) {
    const decrypted = decryptByokSecret(row.ciphertext);
    if (isGdprSafeModeEnabled(row?.team?.aiProviderSettings)) {
      if (
        provider !== MANAGED_TEAM_GATEWAY_PROVIDER &&
        isByokProviderRestrictedInGdprSafeMode(provider)
      ) {
        return undefined;
      }
      if (
        provider === "custom" &&
        parseCustomEndpointConfig(decrypted)?.gdprCompliant !== true
      ) {
        return undefined;
      }
    }
    if (options?.onResolved) options.onResolved(row);
    return decrypted;
  }

  return undefined;
}

async function resolveAgentByokSecret(
  provider: TByokProviderKey,
  lookup?: ByokLookupContext
) {
  const agentId =
    typeof lookup?.agentId === "string" ? lookup.agentId.trim() : "";
  if (!agentId) return undefined;

  const row = await prisma.agentByokApiKey.findUnique({
    where: { agentId_provider: { agentId, provider } },
    select: { enabled: true, ciphertext: true },
  });
  if (!row?.enabled) return undefined;

  const ciphertext = row.ciphertext?.trim();
  return ciphertext ? decryptByokSecret(ciphertext) : undefined;
}

export async function resolveAgentByokApiKey(
  provider: TByokProviderKey,
  lookup?: ByokLookupContext
) {
  if (provider === "baseten") return undefined;
  const decrypted = await resolveAgentByokSecret(provider, lookup);
  if (!decrypted) return undefined;
  if (provider !== "custom") return decrypted;
  return parseCustomEndpointConfig(decrypted)?.apiKey;
}

export async function resolveLookupPlan(lookup?: ByokLookupContext) {
  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return undefined;
  return storePlanIdForProject(null, teamId);
}

export async function compedProTeam(teamId: string | null | undefined) {
  if (!teamId) return false;
  try {
    const team = await prisma.team.findUnique({
      where: { id: teamId },
      select: { compedUntil: true, compedPlan: true },
    });
    const until = team?.compedUntil ? new Date(team.compedUntil).getTime() : NaN;
    return until > Date.now() && team?.compedPlan !== "BYOK";
  } catch {
    return false;
  }
}
