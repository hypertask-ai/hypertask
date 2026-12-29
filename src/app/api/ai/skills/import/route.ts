import type { ProjectId, UserId } from "@/lib/ids";
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getCurrentUserFromCookies } from "@/app/api/ai/_lib/editorAi";
import {
  assertSkillScopeAccess,
  skillErrorResponse,
} from "@/app/api/ai/_lib/skillAccess";
import { importSkillsFromGitHub } from "@/app/api/ai/_lib/skillImport";
import { SkillValidationError } from "@/app/api/ai/_lib/skillMarkdown";
import prisma from "@/lib/prisma";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const importSchema = z.object({
  url: z.string().url(),
  scope: z.enum(["user", "project"]),
  projectId: z.coerce.number().int().positive().optional(),
  teamId: z.string().trim().min(1).optional(),
  dryRun: z.boolean().optional().default(false),
  slugs: z.array(z.string()).optional(),
});

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUserFromCookies();
  if (!user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userId = user.id;

  try {
    const input = importSchema.parse(await request.json());
    const [teamAccessResult, scopeResult] = await Promise.allSettled([
      input.teamId ? hasTeamMembershipAccess(userId, input.teamId) : Promise.resolve(true),
      assertSkillScopeAccess(userId as UserId, input.scope, input.projectId as ProjectId | undefined),
    ]);
    if (!settledValue(teamAccessResult)) return NextResponse.json({ error: "Team access denied" }, { status: 403 });
    const scope = settledValue(scopeResult);
    const parsed = await importSkillsFromGitHub(input.url);
    const selected = input.slugs
      ? parsed.filter((skill) => input.slugs?.includes(skill.slug))
      : parsed;
    if (input.dryRun) return NextResponse.json({ skills: parsed });
    if (selected.length === 0) throw new SkillValidationError("Select at least one skill to import");

    const skills = await prisma.$transaction(
      selected.map((skill) => {
        const data = {
          name: skill.name,
          description: skill.description,
          argumentHint: skill.argumentHint,
          body: skill.body,
          sourceUrl: skill.sourceUrl,
          enabled: true,
          createdById: userId,
        };
        return input.scope === "project"
          ? prisma.aI_Skill.upsert({
              where: {
                projectId_slug: { projectId: scope.projectId as number, slug: skill.slug },
              },
              create: { ...scope, ...data, slug: skill.slug },
              update: data,
            })
          : prisma.aI_Skill.upsert({
              where: { userId_slug: { userId, slug: skill.slug } },
              create: { ...scope, ...data, slug: skill.slug },
              update: data,
            });
      })
    );
    return NextResponse.json({ skills });
  } catch (error) {
    if (
      (error instanceof SkillValidationError || error instanceof z.ZodError)
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    await reportError({
      message: error instanceof Error ? error.message : "AI request failed",
      stack: error instanceof Error ? error.stack : undefined,
      url: "/api/ai/skills/import",
      source: "handled",
      extra: { stage: "request" },
    });
    return skillErrorResponse(error);
  }
}
