import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import type { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { featureModelsResponse, resolveAiFeatureSettingsUpdate } from "@/utils/controllers/teams/aiFeatureModelsLogic";
import { assertUserCanManageTeamByok } from "@/utils/controllers/teams/assertTeamByokAccess";
import { getTeamAiSettingsForViewer } from "@/utils/controllers/teams/getTeamAiSettingsForViewer";
import { updateTeamAiSettingsAtomically } from "@/utils/controllers/teams/updateTeamAiSettingsAtomically";
import { getAiDefaultModelContext, resolveTeamCustomEndpoint } from "@/app/api/ai/_lib/byokKeys";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse,
) => {
  const session = await getSessionUser(
    new Headers(req.headers as Record<string, string>)
  );
  if (!session) return res.status(401).json({ message: "Unauthorized" });
  const user = { id: session.userId, accountId: undefined as string | undefined };
  const [row, haiku55Enabled] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, accountId: true },
    }),
    haiku55ModelEnabled(user.id),
  ]);
  if (!row) return res.status(401).json({ message: "Unauthorized" });
  user.accountId = row.accountId ?? undefined;

  if (req.method === "GET") {
    const teamId =
      typeof req.query.teamId === "string" ? req.query.teamId.trim() : "";
    if (!teamId) return res.status(400).json({ message: "teamId required" });

    const lookup = await getTeamAiSettingsForViewer(
      user.id,
      user.accountId,
      teamId,
    );
    if (!lookup.ok) {
      return res.status(lookup.status).json({ message: lookup.message });
    }

    const [customEndpoint, defaultContext] = await Promise.all([
      resolveTeamCustomEndpoint({ trustedTeamId: teamId }),
      getAiDefaultModelContext({ trustedTeamId: teamId, userId: user.id }, haiku55Enabled),
    ]);
    const customEndpointConfigured = Boolean(customEndpoint);
    return res
      .status(200)
      .json(featureModelsResponse(lookup.settings, customEndpointConfigured, haiku55Enabled, defaultContext));
  }

  if (req.method === "POST") {
    const {
      teamId,
      feature,
      model: requestedModel,
      enabled,
      provider,
      reset,
    } = req.body as {
      teamId?: unknown;
      feature?: unknown;
      model?: unknown;
      enabled?: unknown;
      provider?: unknown;
      reset?: unknown;
    };
    const normalizedTeamId = typeof teamId === "string" ? teamId.trim() : "";
    if (!normalizedTeamId) {
      return res.status(400).json({ message: "teamId required" });
    }

    const gate = await assertUserCanManageTeamByok(
      user.id,
      user.accountId,
      normalizedTeamId,
    );
    if (!gate.ok) {
      return res.status(gate.status).json({ message: gate.message });
    }
    const customEndpointConfigured = Boolean(
      await resolveTeamCustomEndpoint({ trustedTeamId: normalizedTeamId }),
    );

    const update = resolveAiFeatureSettingsUpdate(
      { feature, model: requestedModel, enabled, provider, reset },
      customEndpointConfigured,
      haiku55Enabled,
    );
    if (!update.ok) return res.status(400).json({ message: update.message });

    const nextSettings = await updateTeamAiSettingsAtomically(
      normalizedTeamId,
      update.buildNextSettings,
    );
    if (!nextSettings) {
      return res.status(404).json({ message: "Team not found" });
    }

    const defaultContext = await getAiDefaultModelContext({ trustedTeamId: normalizedTeamId, userId: user.id }, haiku55Enabled);
    return res
      .status(200)
      .json(featureModelsResponse(nextSettings, customEndpointConfigured, haiku55Enabled, defaultContext));
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ message: "Method not allowed" });
};

export default handler;
