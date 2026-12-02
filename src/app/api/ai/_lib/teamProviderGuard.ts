import { getAiModelDefinition, type TAiModelKey } from "@/lib/aiModelOptions";
import {
  aiProviderForModelId,
  getAiProviderInfo,
  isAiProviderKey,
  resolveTeamProviderEnabled,
  type TAiProviderKey,
} from "@/lib/aiProviders";

const TEAM_SETTINGS_TTL_MS = 5_000;

export type AiModelRoute = {
  route: "claude" | "openai" | "openrouter" | "gateway" | "custom";
  modelId: string;
  credential: "platform-anthropic" | "baseten" | "custom" | "key";
  modelKey?: string;
  directProvider?: TAiProviderKey;
};

export type TeamProviderScope = {
  teamId?: string | null;
  projectId?: number | null;
};

export class AiProviderNotAllowedError extends Error {
  readonly provider: TAiProviderKey;

  constructor(provider: TAiProviderKey) {
    super(`${getAiProviderInfo(provider)?.label ?? provider} is turned off for this team.`);
    this.name = "AiProviderNotAllowedError";
    this.provider = provider;
  }
}

type TeamSettingsLookup = { found: false } | { found: true; settings: unknown };

const teamSettingsCache = new Map<string, { expiresAt: number; lookup: Promise<TeamSettingsLookup> }>();

function routeVendor(route: AiModelRoute, definitionProvider?: TAiProviderKey): TAiProviderKey | undefined {
  if (definitionProvider) return definitionProvider;
  if (route.directProvider) return route.directProvider;
  if (route.route === "claude") return "anthropic";
  if (route.route === "openai") return "openai";
  return aiProviderForModelId(route.modelId);
}

export function aiProvidersForModelRoute(route: AiModelRoute): TAiProviderKey[] {
  if (route.route === "custom" || route.credential === "custom") return [];
  if (route.credential === "platform-anthropic") return ["anthropic"];
  const definitionProvider = route.modelKey
    ? getAiModelDefinition(route.modelKey as TAiModelKey)?.provider
    : undefined;
  if (definitionProvider === "custom") return [];
  const vendor = routeVendor(route, definitionProvider);
  const providers = route.route === "openrouter" ? ["openrouter", vendor] : [vendor];
  return [...new Set(providers.filter(isAiProviderKey))];
}

async function readTeamSettings(scope: TeamProviderScope): Promise<TeamSettingsLookup> {
  const { default: prisma } = await import("@/lib/prisma");
  if (scope.teamId) {
    const team = await prisma.team.findUnique({
      where: { id: scope.teamId },
      select: { aiProviderSettings: true },
    });
    return team ? { found: true, settings: team.aiProviderSettings } : { found: false };
  }
  if (scope.projectId != null) {
    const project = await prisma.project.findUnique({
      where: { id: scope.projectId },
      select: { team: { select: { aiProviderSettings: true } } },
    });
    return project?.team ? { found: true, settings: project.team.aiProviderSettings } : { found: false };
  }
  return { found: false };
}

function cachedTeamSettings(scope: TeamProviderScope, now: number): Promise<TeamSettingsLookup> {
  const key = scope.teamId ? `team:${scope.teamId}` : `project:${scope.projectId}`;
  const cached = teamSettingsCache.get(key);
  if (cached && cached.expiresAt > now) return cached.lookup;
  const lookup = readTeamSettings(scope);
  teamSettingsCache.set(key, { expiresAt: now + TEAM_SETTINGS_TTL_MS, lookup });
  lookup.catch(() => {
    if (teamSettingsCache.get(key)?.lookup === lookup) teamSettingsCache.delete(key);
  });
  return lookup;
}

export async function assertTeamAllowsAiProviders(
  scope: TeamProviderScope,
  providers: readonly TAiProviderKey[],
  now = Date.now(),
): Promise<void> {
  if (providers.length === 0 || (!scope.teamId && scope.projectId == null)) return;
  let lookup: TeamSettingsLookup;
  try {
    lookup = await cachedTeamSettings(scope, now);
  } catch {
    const chinaHosted = providers.find((provider) => getAiProviderInfo(provider)?.chinaHosted);
    if (chinaHosted) throw new AiProviderNotAllowedError(chinaHosted);
    return;
  }
  if (!lookup.found) return;
  const blocked = providers.find((provider) => !resolveTeamProviderEnabled(lookup.settings, provider));
  if (blocked) throw new AiProviderNotAllowedError(blocked);
}

export function assertTeamAllowsModelRoute(scope: TeamProviderScope, route: AiModelRoute): Promise<void> {
  return assertTeamAllowsAiProviders(scope, aiProvidersForModelRoute(route));
}
