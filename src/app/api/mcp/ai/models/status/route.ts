import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getTeamGatewayFunding } from "@/app/api/ai/_lib/byokKeys";
import { isOwnKeyOnlySettings } from "@/lib/ai/forcedTeamKey";
import { DUPLICATE_DECISION_MODEL_SLUG } from "@/lib/ai/jevDuplicateHint";
import { readModelCanaryStatus } from "@/lib/ai/modelCanary";
import { isGdprSafeModeEnabled } from "@/lib/aiProviders";
import { PROBLEM_CONTENT_TYPE, problemFields } from "@/lib/api/problemDetails";
import { reportError } from "@/lib/errors/reportError";
import { buildFieldError } from "@/lib/mcp/fieldError";
import { wrapMcpRoute, validateMcpRouteAuth, checkMcpRouteRateLimit } from "@/lib/mcp/routeWrapper";
import prisma from "@/lib/prisma";
import { providerRows } from "@/utils/controllers/teams/aiProviderSettingsView";
import { getTeamAiSettingsForViewer } from "@/utils/controllers/teams/getTeamAiSettingsForViewer";
import { reportAiRequestError } from "@/app/api/ai/_lib/aiErrorReport";
import type { UserId, AgentId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const teamIdParam = z.guid("team_id must be a valid UUID").nullable();

type AuthContext = NonNullable<Awaited<ReturnType<typeof validateMcpRouteAuth>>>;

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function resolveTeamId(ctx: AuthContext, requested: string | null) {
  const scoped = ctx.teamScope?.teamId ?? ctx.management?.teamId ?? null;
  if (scoped) return requested && requested !== scoped ? null : scoped;
  if (requested) return requested;
  const owned = await prisma.team.findMany({
    where: { googleAccount: { userId: ctx.user.id } },
    select: { id: true },
    take: 2,
  });
  return owned.length === 1 ? owned[0].id : null;
}

const JEV = {
  model: DUPLICATE_DECISION_MODEL_SLUG,
};

async function readJev(userId: UserId) {
  try {
    return { ...JEV, enabled: true };
  } catch (error) {
    await reportAiRequestError({
      url: "/api/mcp/ai/models/status",
      stage: "jev",
      error,
      });
    return { ...JEV, enabled: null };
  }
}

async function readSettings(ctx: AuthContext, requested: string | null) {
  const jev = await readJev(ctx.user.id as UserId);
  try {
    const findAccount = async () => prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { accountId: true },
    });
    const [teamIdResult, accountResult] = await Promise.allSettled([
      resolveTeamId(ctx, requested),
      findAccount(),
    ]);
    const teamId = settledValue(teamIdResult);
    if (!teamId) return { teamId: null, gateway: null, jev };

    const account = settledValue(accountResult);
    const lookup = await getTeamAiSettingsForViewer(
      ctx.user.id,
      account?.accountId ?? undefined,
      teamId,
    );
    if (!lookup.ok) return { teamId: null, gateway: null, jev };

    const funding = await getTeamGatewayFunding({
      trustedTeamId: teamId,
      projectId: null,
      userId: ctx.user.id as UserId,
      agentId: ctx.agentId as AgentId | null,
      teamScope: ctx.teamScope,
    }).catch((error: unknown) => {
      console.warn("[mcp ai models status] Could not read gateway funding", error instanceof Error ? error.name : "unknown");
      return undefined;
    });

    return {
      teamId,
      gdprSafeMode: isGdprSafeModeEnabled(lookup.settings),
      ownKeyOnly: isOwnKeyOnlySettings(lookup.settings),
      providers: providerRows(lookup.settings),
      gateway: { configured: Boolean(funding), source: funding?.source ?? null },
      jev,
    };
  } catch (error) {
    await reportAiRequestError({
      url: "/api/mcp/ai/models/status",
      stage: "team",
      error,
      });
    return { teamId: null, gateway: null, providers: [], jev, unreadable: true };
  }
}

export const GET = wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRouteRateLimit(request);
    if (rateLimited) {
      rateLimited.headers.set("Cache-Control", headers["Cache-Control"]);
      return rateLimited;
    }
    const ctx = await validateMcpRouteAuth(request);
    if (!ctx) {
      return NextResponse.json({ success: false, error: "Invalid or missing authentication token." }, { status: 401, headers });
    }
    const requestedTeam = teamIdParam.safeParse(request.nextUrl.searchParams.get("team_id")?.trim() || null);
    if (!requestedTeam.success) {
      const { message } = requestedTeam.error.issues[0];
      return NextResponse.json(
        { ...buildFieldError("invalid_field", "team_id", message), ...problemFields(400, message, request) },
        { status: 400, headers: { ...headers, "Content-Type": PROBLEM_CONTENT_TYPE } },
      );
    }
    const [statusResult, settingsResult] = await Promise.allSettled([
      readModelCanaryStatus(),
      readSettings(ctx, requestedTeam.data),
    ]);
    const status = settledValue(statusResult);
    const settings = settledValue(settingsResult);
    return NextResponse.json({ success: true, ...status, settings }, { headers });
  } catch (error) {
    await reportAiRequestError({
      url: "/api/mcp/ai/models/status",
      stage: "request",
      error,
      });
    return NextResponse.json({ success: false, error: "Model status is unavailable" }, { status: 503, headers });
  }
});
