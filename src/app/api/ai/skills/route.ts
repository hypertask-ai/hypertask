import type { ProjectId, UserId } from "@/lib/ids";
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getCurrentUserFromCookies } from "@/app/api/ai/_lib/editorAi";
import {
  assertProjectAccess,
  ProjectAccessError,
} from "@/app/api/ai/_lib/customInstructions";
import {
  assertSkillScopeAccess,
  skillErrorResponse,
} from "@/app/api/ai/_lib/skillAccess";
import {
  SkillValidationError,
  MAX_SKILL_BODY_BYTES,
  parseSkillMarkdown,
  slugifySkill,
} from "@/app/api/ai/_lib/skillMarkdown";
import prisma from "@/lib/prisma";
import { visibleBuiltInBoardSkills } from "@/lib/ai/builtinBoardSkills";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  scope: z.enum(["user", "project"]).default("user"),
  projectId: z.coerce.number().int().positive().optional(),
  teamId: z.string().trim().min(1).optional(),
  markdown: z.string().optional(),
  rawMarkdown: z.string().optional(),
  slug: z.string().optional(),
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  argumentHint: z.string().nullable().optional(),
  body: z.string().optional(),
  enabled: z.boolean().optional().default(true),
});

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUserFromCookies();
  if (!user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const projectIdValue = request.nextUrl.searchParams.get("projectId");
    const teamId = request.nextUrl.searchParams.get("teamId")?.trim();
    const projectId = projectIdValue ? Number(projectIdValue) : undefined;
    if (projectIdValue && (!Number.isInteger(projectId) || Number(projectId) <= 0)) {
      throw new Error("projectId must be a positive integer");
    }
    const [projectAccessResult, teamAccessResult] = await Promise.allSettled([
      projectId ? assertProjectAccess(user.id as UserId, projectId as ProjectId) : Promise.resolve(),
      teamId ? hasTeamMembershipAccess(user.id, teamId) : Promise.resolve(true),
    ]);
    settledValue(projectAccessResult);
    if (!settledValue(teamAccessResult)) {
      return NextResponse.json({ error: "Team access denied" }, { status: 403 });
    }

    const skills = await prisma.aI_Skill.findMany({
      where: {
        OR: [
          { userId: user.id, projectId: null },
          ...(projectId ? [{ projectId, userId: null }] : []),
        ],
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const builtIns = visibleBuiltInBoardSkills(skills.map((skill) => skill.slug));
    return NextResponse.json({ skills: [...skills, ...builtIns] });
  } catch (error) {
    if (error instanceof ProjectAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    await reportError({
      message: error instanceof Error ? error.message : "AI request failed",
      stack: error instanceof Error ? error.stack : undefined,
      url: "/api/ai/skills",
      source: "handled",
      extra: { stage: "request" },
    });
    return skillErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUserFromCookies();
  if (!user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const input = createSchema.parse(await request.json());
    const [teamAccessResult, scopeResult] = await Promise.allSettled([
      input.teamId ? hasTeamMembershipAccess(user.id, input.teamId) : Promise.resolve(true),
      assertSkillScopeAccess(user.id as UserId, input.scope, input.projectId as ProjectId | undefined),
    ]);
    if (!settledValue(teamAccessResult)) {
      return NextResponse.json({ error: "Team access denied" }, { status: 403 });
    }
    const scope = settledValue(scopeResult);
    const parsed = parseCreateInput(input);
    const skill = await prisma.aI_Skill.create({
      data: {
        ...scope,
        ...parsed,
        enabled: parsed.enabled ?? input.enabled,
        createdById: user.id,
      },
    });
    return NextResponse.json({ skill }, { status: 201 });
  } catch (error) {
    if (
      (error instanceof SkillValidationError || error instanceof z.ZodError)
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof ProjectAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    await reportError({
      message: error instanceof Error ? error.message : "AI request failed",
      stack: error instanceof Error ? error.stack : undefined,
      url: "/api/ai/skills",
      source: "handled",
      extra: { stage: "request" },
    });
    return skillErrorResponse(error);
  }
}

function parseCreateInput(input: z.infer<typeof createSchema>) {
  const markdown = input.markdown ?? input.rawMarkdown;
  if (markdown) return parseSkillMarkdown(markdown, input.name);

  const name = input.name?.trim() || "";
  const slug = slugifySkill(input.slug || name);
  const body = input.body?.trim() || "";
  if (!name) throw new SkillValidationError("Skill name is required");
  if (!slug) throw new SkillValidationError("Skill slug is required");
  if (!body) throw new SkillValidationError("Skill body is required");
  if (Buffer.byteLength(body, "utf8") > MAX_SKILL_BODY_BYTES) {
    throw new SkillValidationError("Skill body exceeds the 64KB limit");
  }
  return {
    name,
    slug,
    body,
    description: input.description?.trim() || null,
    argumentHint: input.argumentHint?.trim() || null,
    enabled: input.enabled,
  };
}
