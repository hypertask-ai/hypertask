import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getServerCookieUser } from "@/lib/auth/serverUser";
import prisma from "@/lib/prisma";
import { extraMinimalProjectWhere } from "@/utils/controllers/projects/getAllMinimal";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const installationBodySchema = z.object({
  teamId: z.unknown().optional(),
  defaultProjectId: z.unknown().optional(),
});
const teamIdSchema = z.string().trim().min(1);
const defaultProjectIdSchema = z.union([z.number(), z.string()])
  .transform((value) => (typeof value === "string" && value.trim() === "" ? Number.NaN : Number(value)))
  .pipe(z.number().int().positive().max(2147483647)).nullable();

export async function GET(request: NextRequest) {
  const user = await getServerCookieUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = teamIdSchema.safeParse(request.nextUrl.searchParams.get("teamId"));
  if (!parsed.success) {
    return NextResponse.json({ error: "teamId required" }, { status: 400 });
  }
  const teamId = parsed.data;
  const [allowed, install] = await Promise.all([
    hasTeamMembershipAccess(user.id, teamId),
    prisma.slackInstall.findUnique({
      where: { teamId },
      select: {
        defaultProjectId: true,
        slackTeamId: true,
        slackTeamName: true,
      },
    }),
  ]);
  if (!allowed) {
    return NextResponse.json({ error: "Team access denied" }, { status: 403 });
  }
  return NextResponse.json({ install });
}

export async function PATCH(request: NextRequest) {
  return withAgentScopeRequest(request, () => updateInstallation(request));
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function updateInstallation(request: NextRequest) {
  const parsed = installationBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[slack/installation] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const body = parsed.data;

  const projectId = defaultProjectIdSchema.safeParse(body.defaultProjectId);
  const setsProject = projectId.success && projectId.data !== null;
  const readSession = async () => (setsProject ? getSessionUser(request.headers) : null);
  const [accessResult, sessionResult] = await Promise.allSettled([
    getAuthorizedTeam(body.teamId),
    readSession(),
  ]);
  const access = settledValue(accessResult);
  if (access instanceof NextResponse) return access;
  const actingAgentId = settledValue(sessionResult)?.agentId;

  if (!projectId.success) {
    return NextResponse.json(
      { error: "Valid defaultProjectId required" },
      { status: 400 },
    );
  }
  const defaultProjectId = projectId.data;
  if (defaultProjectId !== null) {
    const project = await prisma.project.findFirst({
      where: {
        AND: [
          extraMinimalProjectWhere(access.userId),
          getProjectWhere(access.userId, actingAgentId),
          { id: defaultProjectId, teamId: access.teamId },
        ],
      },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json(
        { error: "Project is not available to this team" },
        { status: 403 },
      );
    }
  }

  const rows = await prisma.$queryRaw<{ defaultProjectId: number | null; slackTeamId: string; slackTeamName: string }[]>`
    UPDATE "SlackInstall"
    SET "defaultProjectId" = ${defaultProjectId}
    WHERE "teamId" = ${access.teamId}
    RETURNING "defaultProjectId", "slackTeamId", "slackTeamName"
  `;
  const install = rows[0] ?? null;
  if (!install) {
    return NextResponse.json(
      { error: "Slack installation not found" },
      { status: 404 },
    );
  }
  return NextResponse.json({ install });
}

export async function DELETE(request: NextRequest) {
  const parsed = installationBodySchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[slack/installation] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const access = await getAuthorizedTeam(parsed.data.teamId);
  if (access instanceof NextResponse) return access;

  await prisma.slackInstall.deleteMany({ where: { teamId: access.teamId } });
  return NextResponse.json({ success: true });
}

async function getAuthorizedTeam(teamIdValue: unknown) {
  const user = await getServerCookieUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = teamIdSchema.safeParse(teamIdValue);
  if (!parsed.success) {
    return NextResponse.json({ error: "teamId required" }, { status: 400 });
  }
  const teamId = parsed.data;
  if (!(await hasTeamMembershipAccess(user.id, teamId))) {
    return NextResponse.json({ error: "Team access denied" }, { status: 403 });
  }
  return { teamId, userId: user.id };
}
