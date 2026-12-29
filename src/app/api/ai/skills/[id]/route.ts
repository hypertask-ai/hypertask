import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getCurrentUserFromCookies } from "@/app/api/ai/_lib/editorAi";
import {
  getAccessibleSkill,
  skillErrorResponse,
} from "@/app/api/ai/_lib/skillAccess";
import {
  SkillValidationError,
  MAX_SKILL_BODY_BYTES,
  parseSkillMarkdown,
  slugifySkill,
} from "@/app/api/ai/_lib/skillMarkdown";
import type { UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateSchema = z.object({
  markdown: z.string().optional(),
  rawMarkdown: z.string().optional(),
  slug: z.string().optional(),
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  argumentHint: z.string().nullable().optional(),
  body: z.string().optional(),
  enabled: z.boolean().optional(),
  teamId: z.string().trim().min(1).nullable().optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const user = await getCurrentUserFromCookies();
  if (!user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userId = user.id;

  try {
    const [skillResult, inputResult] = await Promise.allSettled([
      loadSkill(userId as UserId, context),
      (async () => {
        const input = updateSchema.parse(await request.json());
        const teamOk = input.teamId ? await hasTeamMembershipAccess(userId, input.teamId) : true;
        return { input, teamOk };
      })(),
    ]);
    const skill = settledValue(skillResult);
    const { input, teamOk } = settledValue(inputResult);
    if (!teamOk) {
      return NextResponse.json({ error: "Team access denied" }, { status: 403 });
    }
    const markdown = input.markdown ?? input.rawMarkdown;
    const data = markdown
      ? parseSkillMarkdown(markdown)
      : parseUpdateFields(input, skill.slug);
    const updated = await prisma.aI_Skill.update({
      where: { id: skill.id },
      data: {
        ...data,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      },
    });
    return NextResponse.json({ skill: updated });
  } catch (error) {
    if (
      (error instanceof SkillValidationError || error instanceof z.ZodError)
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    await reportError({
      message: error instanceof Error ? error.message : "AI request failed",
      stack: error instanceof Error ? error.stack : undefined,
      url: "/api/ai/skills/[id]",
      source: "handled",
      extra: { stage: "request" },
    });
    return skillErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const user = await getCurrentUserFromCookies();
  if (!user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const teamId = request.nextUrl.searchParams.get("teamId")?.trim();
    const [teamAccessResult, skillResult] = await Promise.allSettled([
      teamId ? hasTeamMembershipAccess(user.id, teamId) : Promise.resolve(true),
      loadSkill(user.id as UserId, context),
    ]);
    if (!settledValue(teamAccessResult)) {
      return NextResponse.json({ error: "Team access denied" }, { status: 403 });
    }
    const skill = settledValue(skillResult);
    await prisma.aI_Skill.delete({ where: { id: skill.id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    await reportError({
      message: error instanceof Error ? error.message : "AI request failed",
      stack: error instanceof Error ? error.stack : undefined,
      url: "/api/ai/skills/[id]",
      source: "handled",
      extra: { stage: "request" },
    });
    return skillErrorResponse(error);
  }
}

async function loadSkill(userId: UserId, context: RouteContext) {
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid skill id");
  return getAccessibleSkill(userId as UserId, id);
}

function parseUpdateFields(input: z.infer<typeof updateSchema>, currentSlug: string) {
  const data: Record<string, string | null> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new SkillValidationError("Skill name is required");
    data.name = name;
  }
  if (input.slug !== undefined) {
    const slug = slugifySkill(input.slug);
    if (!slug) throw new SkillValidationError("Skill slug is required");
    data.slug = slug;
  } else if (!currentSlug) {
    throw new SkillValidationError("Skill slug is required");
  }
  if (input.body !== undefined) {
    const body = input.body.trim();
    if (!body) throw new SkillValidationError("Skill body is required");
    if (Buffer.byteLength(body, "utf8") > MAX_SKILL_BODY_BYTES) {
      throw new SkillValidationError("Skill body exceeds the 64KB limit");
    }
    data.body = body;
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null;
  if (input.argumentHint !== undefined) data.argumentHint = input.argumentHint?.trim() || null;
  return data;
}
