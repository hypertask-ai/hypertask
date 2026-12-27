import type { Project, Team } from "@prisma/client";
import type { LanguageModelMiddleware } from "ai";
import { isCustomEndpointConfig } from "@/lib/ai/customEndpoint";
import { resolveTeamProviderEnabled, type TAiProviderKey } from "@/lib/aiProviders";
import type { ProjectId, TeamId } from "@/lib/ids";

const TEAM_SETTINGS_TTL_MS = 5_000;

export const CHINA_HOSTED_AI_PROVIDERS: ReadonlySet<TAiProviderKey> = new Set(["deepseek", "moonshot", "zhipu", "alibaba"]);

const MODEL_SLUG_VENDORS: Record<string, TAiProviderKey> = {
  openai: "openai", anthropic: "anthropic", google: "google", xai: "xai",
  deepseek: "deepseek", "deepseek-ai": "deepseek", moonshot: "moonshot", moonshotai: "moonshot",
  alibaba: "alibaba", qwen: "alibaba", zai: "zhipu", "z-ai": "zhipu", "zai-org": "zhipu", zhipu: "zhipu",
};

const MODEL_NAME_VENDORS: ReadonlyArray<readonly [RegExp, TAiProviderKey]> = [
  [/^claude-/, "anthropic"], [/^(gpt-|o\d|text-embedding-)/, "openai"], [/^gemini-/, "google"], [/^grok-/, "xai"],
  [/^deepseek/, "deepseek"], [/^kimi-/, "moonshot"], [/^qwen/, "alibaba"], [/^glm-/, "zhipu"],
];

export type AiModelRoute = {
  provider: "claude" | "openai" | "openrouter" | "gateway" | "custom";
  modelId: string;
  credential?: unknown;
  modelOption?: { model?: string; modelKey?: string; source?: string };
  directProvider?: TAiProviderKey;
};

type TeamProviderScope = { teamId?: TeamId | Team["id"] | null; projectId?: ProjectId | Project["id"] | null };
type TeamSettingsLookup = { found: false } | { found: true; settings: unknown };

export class AiProviderNotAllowedError extends Error {
  readonly provider: TAiProviderKey;

  constructor(provider: TAiProviderKey) {
    super(`The ${provider} AI provider is turned off for this team.`);
    this.name = "AiProviderNotAllowedError";
    this.provider = provider;
  }
}

export function aiProviderForModelId(modelId: string | undefined): TAiProviderKey | undefined {
  const normalized = (modelId ?? "").trim().toLowerCase();
  const separator = normalized.indexOf("/");
  const vendor = separator >= 0 ? MODEL_SLUG_VENDORS[normalized.slice(0, separator)] : undefined;
  const name = normalized.slice(separator + 1);
  return vendor ?? MODEL_NAME_VENDORS.find(([pattern]) => pattern.test(name))?.[1];
}

function credentialKind(credential: unknown): unknown {
  return credential && typeof credential === "object" ? (credential as { kind?: unknown }).kind : undefined;
}

export function aiProvidersForModelRoute(route: AiModelRoute): TAiProviderKey[] {
  if (route.provider === "custom" || route.modelOption?.source === "custom" || isCustomEndpointConfig(route.credential)) return [];
  if (credentialKind(route.credential) === "platform-anthropic") return ["anthropic"];
  const vendor = route.directProvider ??
    (route.provider === "claude" ? "anthropic" : route.provider === "openai" ? "openai" : undefined) ??
    aiProviderForModelId(route.modelOption?.model) ??
    aiProviderForModelId(route.modelId) ??
    aiProviderForModelId(route.modelOption?.modelKey);
  const providers = route.provider === "openrouter" ? ["openrouter" as const, vendor] : [vendor];
  return [...new Set(providers.filter((provider): provider is TAiProviderKey => Boolean(provider)))];
}

const teamSettingsCache = new Map<string, { expiresAt: number; lookup: Promise<TeamSettingsLookup> }>();

async function readTeamSettings(scope: TeamProviderScope): Promise<TeamSettingsLookup> {
  const { default: prisma } = await import("@/lib/prisma");
  if (scope.teamId) {
    const team = await prisma.team.findUnique({ where: { id: scope.teamId }, select: { aiProviderSettings: true } });
    return team ? { found: true, settings: team.aiProviderSettings } : { found: false };
  }
  const project = await prisma.project.findUnique({
    relationLoadStrategy: "join",
    where: { id: scope.projectId! },
    select: { team: { select: { aiProviderSettings: true } } },
  });
  return project?.team ? { found: true, settings: project.team.aiProviderSettings } : { found: false };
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

export async function assertTeamAllowsModelRoute(scope: TeamProviderScope, route: AiModelRoute, now = Date.now()): Promise<void> {
  if (!scope.teamId && scope.projectId == null) return;
  const providers = aiProvidersForModelRoute(route);
  if (providers.length === 0) return;
  let lookup: TeamSettingsLookup;
  try {
    lookup = await cachedTeamSettings(scope, now);
  } catch {
    const chinaHosted = providers.find((provider) => CHINA_HOSTED_AI_PROVIDERS.has(provider));
    if (chinaHosted) throw new AiProviderNotAllowedError(chinaHosted);
    return;
  }
  if (!lookup.found) return;
  const blocked = providers.find((provider) => !resolveTeamProviderEnabled(lookup.settings, provider));
  if (blocked) throw new AiProviderNotAllowedError(blocked);
}

export function createTeamProviderGuardMiddleware(scope: TeamProviderScope, route: AiModelRoute): LanguageModelMiddleware {
  const assertAllowed = () => assertTeamAllowsModelRoute({ teamId: scope.teamId, projectId: scope.projectId }, route);
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate }) => {
      await assertAllowed();
      return doGenerate();
    },
    wrapStream: async ({ doStream }) => {
      await assertAllowed();
      return doStream();
    },
  };
}
