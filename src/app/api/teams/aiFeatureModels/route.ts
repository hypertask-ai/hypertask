import type { UserId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";
import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { featureModelsResponse, resolveAiFeatureSettingsUpdate } from "@/utils/controllers/teams/aiFeatureModelsLogic";
import { assertUserCanManageTeamByok } from "@/utils/controllers/teams/assertTeamByokAccess";
import { getTeamAiSettingsForViewer } from "@/utils/controllers/teams/getTeamAiSettingsForViewer";
import { updateTeamAiSettingsAtomically } from "@/utils/controllers/teams/updateTeamAiSettingsAtomically";
import { getAiDefaultModelContext, resolveTeamCustomEndpoint } from "@/app/api/ai/_lib/byokKeys";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";

export const runtime = "nodejs";

const querySchema = z.object({ teamId: z.string().trim().min(1) });
const bodySchema = z.object({
  teamId: z.string().trim().min(1),
  feature: z.unknown().optional(),
  model: z.unknown().optional(),
  enabled: z.unknown().optional(),
  provider: z.unknown().optional(),
  reset: z.unknown().optional(),
});

const handler: TaskWriteRoute = async (req, authenticatedSession) => {
  const session = authenticatedSession ?? (await getSessionUser(req.headers));
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const [row, haiku55Enabled] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, accountId: true },
    }),
    haiku55ModelEnabled(session.userId),
  ]);
  if (!row) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const user = { id: session.userId, accountId: row.accountId ?? undefined };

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

    const [customEndpoint, defaultContext] = await Promise.all([
      resolveTeamCustomEndpoint({ trustedTeamId: teamId }),
      getAiDefaultModelContext({ trustedTeamId: teamId, userId: user.id as UserId }, haiku55Enabled),
    ]);
    const customEndpointConfigured = Boolean(customEndpoint);
    return NextResponse.json(
      featureModelsResponse(lookup.settings, customEndpointConfigured, haiku55Enabled, defaultContext),
    );
  }

  if (req.method === "POST") {
    const body = bodySchema.safeParse(await req.json());
    if (!body.success) return NextResponse.json({ message: "teamId required" }, { status: 400 });
    const { teamId, ...requested } = body.data;

    const gate = await assertUserCanManageTeamByok(
      user.id,
      user.accountId,
      teamId,
    );
    if (!gate.ok) {
      return NextResponse.json({ message: gate.message }, { status: gate.status });
    }
    const customEndpointConfigured = Boolean(
      await resolveTeamCustomEndpoint({ trustedTeamId: teamId }),
    );

    const update = resolveAiFeatureSettingsUpdate(
      requested,
      customEndpointConfigured,
      haiku55Enabled,
    );
    if (!update.ok) return NextResponse.json({ message: update.message }, { status: 400 });

    const nextSettings = await updateTeamAiSettingsAtomically(
      teamId,
      update.buildNextSettings,
    );
    if (!nextSettings) {
      return NextResponse.json({ message: "Team not found" }, { status: 404 });
    }

    const defaultContext = await getAiDefaultModelContext({ trustedTeamId: teamId, userId: user.id as UserId }, haiku55Enabled);
    return NextResponse.json(
      featureModelsResponse(nextSettings, customEndpointConfigured, haiku55Enabled, defaultContext),
    );
  }

  return NextResponse.json(
    { message: "Method not allowed" },
    { status: 405, headers: { Allow: "GET, POST" } },
  );
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  "*": async () => handler,
}, { authorizationEndpoint: "shared-session" });
