import type { AI_Skill, User } from "@prisma/client";
import { HTPR_7745_BUILTIN_BOARD_SKILLS_FLAG } from "@/lib/flags/definitions/htpr-7745-builtin-board-skills";
import { userIdSchema } from "@/lib/ids";

export type BuiltInBoardSkill = AI_Skill & { builtIn: true; version: number };

const EPOCH = new Date(0);

const STARTERS = [
  {
    slug: "inbox-triage",
    name: "Inbox triage",
    description: "Sort inbox items into decisions, replies needed, FYI, and noise, each with a link.",
    body: "Sort every inbox item into four groups: decisions, replies needed, FYI, and noise. Put a link to each item next to it. Keep items in each group by urgency. Say nothing else.",
  },
  {
    slug: "board-triage",
    name: "Board triage",
    description: "Sort a board column into needs you, important finished, bugs fixed, and safe to archive.",
    body: "Sort the tickets in the named board column into needs you, important finished, bugs fixed, and safe to archive. Put a link to each ticket next to it. If no column is named, use Done. Say nothing else.",
  },
  {
    slug: "catch-me-up",
    name: "Catch me up",
    description: "Summarize what changed and what is still open since you last looked, with links.",
    body: "Summarize what changed and what is still open on this board since the user last looked. Put a link next to every item. Put what needs the user first and keep it short.",
  },
  {
    slug: "decisions",
    name: "Decisions",
    description: "List every open question waiting for you, with a link to the exact comment.",
    body: "List every open question waiting for the user on this board. For each one, quote the question and link the exact comment it sits in. Say nothing else.",
  },
  {
    slug: "write-a-ticket",
    name: "Write a ticket",
    description: "Turn rough text or a screenshot into a clear structured ticket.",
    body: "Turn the user's rough text or screenshot into a clear ticket with a short title, a short description of the problem, and numbered acceptance checks. Show one draft and do not save it.",
  },
] as const;

export const BUILT_IN_BOARD_SKILLS: readonly BuiltInBoardSkill[] = STARTERS.map((starter, index) => ({
  id: -(index + 2),
  projectId: null,
  userId: null,
  slug: starter.slug,
  name: starter.name,
  description: starter.description,
  argumentHint: null,
  body: starter.body,
  sourceUrl: null,
  enabled: true,
  createdById: 0,
  createdAt: EPOCH,
  updatedAt: EPOCH,
  builtIn: true,
  version: 1,
}));

const BUILT_IN_SLUGS = new Set(BUILT_IN_BOARD_SKILLS.map((skill) => skill.slug));

export function isBuiltInBoardSkill(skill: { slug?: string; builtIn?: boolean }): boolean {
  return skill.builtIn === true;
}

export function isBuiltInBoardSlug(slug: string): boolean {
  return BUILT_IN_SLUGS.has(slug);
}

export async function builtInBoardSkillsEnabled(userId: User["id"]): Promise<boolean> {
  try {
    const { isFeatureEnabled } = await import("@/lib/flags");
    return await isFeatureEnabled(HTPR_7745_BUILTIN_BOARD_SKILLS_FLAG, userIdSchema.parse(userId));
  } catch {
    return false;
  }
}

export function visibleBuiltInBoardSkills(
  customSlugs: Iterable<string>,
  enabled: boolean
): BuiltInBoardSkill[] {
  if (!enabled) return [];
  const owned = new Set(customSlugs);
  return BUILT_IN_BOARD_SKILLS.filter((skill) => !owned.has(skill.slug));
}
