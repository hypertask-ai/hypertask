import { Prisma } from "@prisma/client";
import type { BoardKnowledgePrincipal } from "@/app/api/ai/_lib/customInstructions";
import { skillErrorResponse } from "@/app/api/ai/_lib/skillAccess";
import { internalServerProblem } from "@/lib/api/problemDetails";
import { isDatabaseError } from "@/lib/errors/isDatabaseError";

export function mcpSkillErrorResponse(error: unknown, principal?: BoardKnowledgePrincipal) {
  const conflict = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
  if (!conflict && isDatabaseError(error)) return internalServerProblem(error, undefined, "Skill request failed");
  return skillErrorResponse(error, principal);
}
