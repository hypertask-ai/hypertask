import type { UserId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import {
  enabledProvidersForTeam,
  getAiProviderInfo,
  getActiveGdprProviderTestLease,
  isAiProviderKey,
  isGdprSafeModeEnabled,
  type TAiProviderKey,
} from "@/lib/aiProviders";
import { assertUserCanManageTeamByok, teamOwnerName } from "@/utils/controllers/teams/assertTeamByokAccess";
import { getTeamAiSettingsForViewer } from "@/utils/controllers/teams/getTeamAiSettingsForViewer";
import { updateTeamAiSettingsAtomically } from "@/utils/controllers/teams/updateTeamAiSettingsAtomically";
import {
  currentProviderOverrides,
  currentSettings,
  providerRows,
} from "@/utils/controllers/teams/aiProviderSettingsView";
import prisma from "@/lib/prisma";
import { getOpenAiOnlyDefaultContext } from "@/app/api/ai/_lib/byokKeys";
import { isOwnKeyOnlySettings } from "@/lib/ai/forcedTeamKey";
import { getSessionUser } from "@/lib/auth/getSessionUser";

export const runtime = "nodejs";

const querySchema = z.object({ teamId: z.string().trim().min(1) });
const bodySchema = z.object({
  teamId: z.string().min(1),
  provider: z.unknown().optional(),
  enabled: z.unknown().optional(),
  gdprSafeMode: z.unknown().optional(),
});

class ProviderSettingsError extends Error {}

const handler: TaskWriteRoute = async (req, authenticatedSession) => {
  const session = authenticatedSession ?? (await getSessionUser(req.headers));
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const row = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, accountId: true },
  });
  if (!row) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const user = { id: row.id, accountId: row.accountId ?? undefined };

  if (req.method === "GET") {
    const query = querySchema.safeParse(req.query);
    if (!query.success) return NextResponse.json({ message: "teamId required" }, { status: 400 });
    const { teamId } = query.data;

    const lookup = await getTeamAiSettingsForViewer(
      user.id,
      user.accountId,
      teamId,
    );
    if (!lookup.ok) {
      return NextResponse.json({ message: lookup.message }, { status: lookup.status });
    }

    const [defaultModelContext, ownerName] = await Promise.all([
      getOpenAiOnlyDefaultContext({ trustedTeamId: teamId, userId: user.id as UserId }).catch(() => ({ openaiOnlyDefaultEnabled: false, hasDirectOpenAiKey: false, hasClaudeRoute: false })),
      lookup.canManage ? Promise.resolve(null) : teamOwnerName(lookup.ownerUserId),
    ]);
    const { openaiOnlyDefaultEnabled, hasDirectOpenAiKey, hasClaudeRoute } = defaultModelContext;
    return NextResponse.json({
      canManage: lookup.canManage,
      defaultModelContext: { openaiOnlyDefaultEnabled, hasDirectOpenAiKey, hasClaudeRoute },
      gdprSafeMode: isGdprSafeModeEnabled(lookup.settings),
      ownerName,
      ownKeyOnly: isOwnKeyOnlySettings(lookup.settings),
      providers: providerRows(lookup.settings),
    });
  }

  if (req.method === "POST") {
    const rawBody: unknown = await req.json();
    if (rawBody === null) throw new TypeError("Request body is null");
    const body = bodySchema.safeParse(rawBody);
    if (!body.success) {
      return NextResponse.json({ message: "teamId required" }, { status: 400 });
    }
    const { teamId, provider, enabled, gdprSafeMode } = body.data;
    const updatingSafeMode = typeof gdprSafeMode === "boolean";
    if (!updatingSafeMode) {
      if (!isAiProviderKey(provider)) {
        return NextResponse.json({ message: "Invalid provider" }, { status: 400 });
      }
      if (typeof enabled !== "boolean") {
        return NextResponse.json({ message: "enabled boolean required" }, { status: 400 });
      }
    }

    const gate = await assertUserCanManageTeamByok(
      user.id,
      user.accountId,
      teamId,
    );
    if (!gate.ok) {
      return NextResponse.json({ message: gate.message }, { status: gate.status });
    }

    let nextSettings: Record<string, unknown> | null;
    try {
      nextSettings = await updateTeamAiSettingsAtomically(
        teamId,
        (lockedSettings) => {
          if (
            updatingSafeMode &&
            gdprSafeMode === true &&
            getActiveGdprProviderTestLease(lockedSettings)
          ) {
            throw new ProviderSettingsError(
              "Wait for the provider key test to finish before enabling GDPR safe mode",
            );
          }
          if (
            !updatingSafeMode &&
            enabled === true &&
            isGdprSafeModeEnabled(lockedSettings) &&
            isAiProviderKey(provider) &&
            getAiProviderInfo(provider)?.chinaHosted
          ) {
            throw new ProviderSettingsError(
              "Turn off GDPR safe mode before enabling this provider",
            );
          }

          const next = updatingSafeMode
            ? {
                ...currentSettings(lockedSettings),
                gdprSafeMode,
              }
            : {
                ...currentSettings(lockedSettings),
                providers: {
                  ...currentProviderOverrides(lockedSettings),
                  [provider as TAiProviderKey]: enabled as boolean,
                },
              };

          if (enabledProvidersForTeam(next).length === 0) {
            throw new ProviderSettingsError(
              "At least one AI provider must remain enabled",
            );
          }
          return next;
        },
      );
    } catch (error) {
      if (error instanceof ProviderSettingsError) {
        return NextResponse.json({ message: error.message }, { status: 400 });
      }
      throw error;
    }
    if (!nextSettings) {
      return NextResponse.json({ message: "Team not found" }, { status: 404 });
    }

    const { openaiOnlyDefaultEnabled, hasDirectOpenAiKey, hasClaudeRoute } = await getOpenAiOnlyDefaultContext({ trustedTeamId: teamId, userId: user.id as UserId }).catch(() => ({ openaiOnlyDefaultEnabled: false, hasDirectOpenAiKey: false, hasClaudeRoute: false }));
    return NextResponse.json({
      canManage: true,
      defaultModelContext: { openaiOnlyDefaultEnabled, hasDirectOpenAiKey, hasClaudeRoute },
      gdprSafeMode: isGdprSafeModeEnabled(nextSettings),
      ownerName: null,
      providers: providerRows(nextSettings),
    });
  }

  return NextResponse.json(
    { message: "Method not allowed" },
    { status: 405, headers: { Allow: "GET, POST" } },
  );
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  "*": async () => handler,
}, { authorizationEndpoint: "shared-session" });
