import { getTeamGatewayFunding, isOurGatewayKey, resolveTeamByokApiKey } from "@/app/api/ai/_lib/byokKeys";
import { remainingSpendPathEnabled, resolveTeamAllowancePolicy } from "@/app/api/ai/_lib/planAllowancePolicy";
import { reservePlanAllowance, settlePlanAllowance, teamAllowanceSnapshot, SharedAiAllowanceExceededError } from "@/app/api/ai/_lib/sharedAllowance";
import { storePlanIdForProject } from "@/app/api/ai/_lib/planGate";
import prisma from "@/lib/prisma";
import type { TeamId } from "@/lib/ids";
import { embeddingCostUsd, embeddingDecision, upperBoundTokens, type EmbeddingDecision } from "@/lib/ai/spend/remainingSpend";

type Route = { mode: EmbeddingDecision; httpKey?: string; allowanceKey?: string; fundingSource?: "shared" | "managed" };
async function routeForTeam(teamId: TeamId | string): Promise<Route> {
  if (!await remainingSpendPathEnabled(teamId).catch(() => false)) return { mode: "current" };
  const [plan, openai, gateway, funding] = await Promise.all([
    storePlanIdForProject(null, teamId).catch((error: unknown) => {
      console.warn("[ai/spend/embeddingRoute] store plan lookup failed", error instanceof Error ? error.name : "unknown");
      return null;
    }),
    resolveTeamByokApiKey("openai", { trustedTeamId: teamId }).catch((error: unknown) => {
      console.warn("[ai/spend/embeddingRoute] OpenAI key lookup failed", error instanceof Error ? error.name : "unknown");
      return undefined;
    }),
    resolveTeamByokApiKey("gateway", { trustedTeamId: teamId }).catch((error: unknown) => {
      console.warn("[ai/spend/embeddingRoute] gateway key lookup failed", error instanceof Error ? error.name : "unknown");
      return undefined;
    }),
    getTeamGatewayFunding({ trustedTeamId: teamId }).catch((error: unknown) => {
      console.warn("[ai/spend/embeddingRoute] gateway funding lookup failed", error instanceof Error ? error.name : "unknown");
      return undefined;
    }),
  ]);
  const ownKey = [openai, gateway].find((key) => typeof key === "string" && key.trim() && !isOurGatewayKey(key));
  const source = funding && funding.source !== "customer" ? funding.source : undefined;
  let overCap = !source;
  if (source && funding) {
    const policy = await resolveTeamAllowancePolicy(teamId, source);
    const snapshot = policy.mode === "plan" ? await teamAllowanceSnapshot(teamId, policy.monthlyUsd, policy, { userId: 0, gatewayApiKey: funding.apiKey, fundingSource: source }).catch((error: unknown) => {
      console.warn("[ai/spend/embeddingRoute] allowance snapshot failed", error instanceof Error ? error.name : "unknown");
      return null;
    }) : null;
    overCap = policy.mode !== "plan" || !snapshot || snapshot.usedUsd >= snapshot.allowanceUsd;
  }
  const mode = embeddingDecision({ spendPathOn: true, plan, hasOwnKey: Boolean(ownKey), overCap, canCharge: Boolean(source) });
  if (mode === "customer-key" && ownKey) return { mode, httpKey: ownKey };
  if (mode === "vector" && source && funding) return { mode, allowanceKey: funding.apiKey, fundingSource: source };
  return { mode: mode === "vector" ? "keyword" : mode };
}
async function charge<T>(teamId: TeamId | string, texts: string[], key: string, source: "shared" | "managed", work: () => Promise<T>) {
  const policy = await resolveTeamAllowancePolicy(teamId, source);
  if (policy.mode !== "plan") return work();
  const micro = Math.max(1, Math.ceil(texts.reduce((sum, text) => sum + embeddingCostUsd(upperBoundTokens(text)), 0) * 1_000_000));
  const reservation = await reservePlanAllowance({ teamId, policy, gatewayApiKey: key, fundingSource: source, amountUsd: micro / 1_000_000, amountMicroUsd: micro, lane: "visible", userId: 0 });
  let result!: T;
  try { result = await work(); }
  catch (error) {
    await settlePlanAllowance(reservation, 0, "error").catch((settleError: unknown) => {
      console.warn("[ai/spend/embeddingRoute] allowance release failed", settleError instanceof Error ? settleError.name : "unknown");
      return undefined;
    });
    throw error;
  }
  await settlePlanAllowance(reservation, micro / 1_000_000, "finish");
  return result;
}
async function teamIds(projectIds: number[]) {
  const ids = [...new Set(projectIds.filter((id) => Number.isInteger(id)))];
  if (ids.length === 0) return [];
  const projects = await prisma.project.findMany({ where: { id: { in: ids } }, select: { teamId: true } });
  return [...new Set(projects.map((project) => project.teamId).filter((id): id is string => Boolean(id)))];
}
const ROUTE_TTL_MS = 60_000;
const routeCache = new Map<string, { at: number; value: Promise<(Route & { teamId?: TeamId | string }) | "mixed-keyword"> }>();

export function resetEmbeddingSpendModeCacheForTests() {
  routeCache.clear();
}

function spendModeKey(projectIds: number[], teamId?: TeamId | string | null) {
  if (teamId) return `team:${teamId}`;
  const ids = [...new Set(projectIds.filter((id) => Number.isInteger(id)))].sort((a, b) => a - b);
  return `projects:${ids.join(",")}`;
}

function rememberRoute(key: string, load: () => Promise<(Route & { teamId?: TeamId | string }) | "mixed-keyword">) {
  const now = Date.now();
  const hit = routeCache.get(key);
  if (hit && now - hit.at < ROUTE_TTL_MS) return hit.value;
  if (routeCache.size > 200) {
    for (const [cachedKey, cached] of routeCache) {
      if (now - cached.at >= ROUTE_TTL_MS) routeCache.delete(cachedKey);
    }
    if (routeCache.size > 200) routeCache.clear();
  }
  const value = load().then((route) => {
    if (route !== "mixed-keyword" && (route.httpKey || route.allowanceKey)) {
      const current = routeCache.get(key);
      if (current?.value === value) routeCache.delete(key);
    }
    return route;
  });
  routeCache.set(key, { at: now, value });
  value.catch(() => {
    const current = routeCache.get(key);
    if (current?.value === value) routeCache.delete(key);
  });
  return value;
}

async function resolveEmbeddingSpendMode(projectIds: number[], teamId?: TeamId | string | null): Promise<(Route & { teamId?: TeamId | string }) | "mixed-keyword"> {
  const ids = teamId ? [teamId] : await teamIds(projectIds);
  if (ids.length !== 1) {
    if (ids.length === 0) return { mode: "current" };
    const routes = await Promise.all(ids.map((id) => routeForTeam(id)));
    return routes.some((route) => route.mode !== "current") ? "mixed-keyword" : { mode: "current" };
  }
  return { ...(await routeForTeam(ids[0])), teamId: ids[0] };
}

export async function embeddingSpendMode(projectIds: number[], teamId?: TeamId | string | null) {
  return rememberRoute(spendModeKey(projectIds, teamId), () => resolveEmbeddingSpendMode(projectIds, teamId));
}
export async function withSpendCharge<T>(route: Route, teamId: TeamId | string, texts: string[], work: () => Promise<T>) {
  if (route.mode === "vector" && route.allowanceKey && route.fundingSource) {
    try { return await charge(teamId, texts, route.allowanceKey, route.fundingSource, work); }
    catch (error) { if (error instanceof SharedAiAllowanceExceededError) return null; throw error; }
  }
  return work();
}
