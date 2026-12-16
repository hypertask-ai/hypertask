export const COMMENT_SLASH_SKILL_EVENT = "comment-slash-skill";

export type CommentSlashSkill = {
  slug?: string | null;
  name?: string | null;
  description?: string | null;
  body?: string | null;
};

export type CommentSlashTask = {
  title?: string | null;
  ticketNumber?: string | null;
  uniqueIndex?: number | null;
  description_?: { content?: string | null } | null;
} | null | undefined;

export type CommentSlashSkillEventDetail = {
  targetId: string;
  skill: CommentSlashSkill;
};

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  "#39": "'",
};

function plainText(value: string | null | undefined): string {
  const source = String(value ?? "");
  let stripped = "";
  let tag = "";
  let inTag = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "<") {
      inTag = true;
      tag = "";
      continue;
    }
    if (char === ">" && inTag) {
      inTag = false;
      const name = tag.replace(/\s+/g, "").replace(/\/$/, "").toLowerCase();
      if (name === "br" || /^\/(p|div|li|h[1-6])$/.test(name)) stripped += "\n";
      continue;
    }
    if (inTag) {
      tag += char;
    } else {
      stripped += char;
    }
  }
  return stripped
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/gi, (_, key: string) => ENTITIES[key.toLowerCase()] ?? _)
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export function buildCommentSkillPrompt({
  skill,
  task,
  commentDraft,
}: {
  skill: CommentSlashSkill;
  task: CommentSlashTask;
  commentDraft: string;
}): string {
  const name = String(skill?.name ?? skill?.slug ?? "Selected skill").trim();
  const instructions = String(skill?.body ?? "").trim() || String(skill?.description ?? "").trim();
  const ticketNumber = String(task?.ticketNumber ?? "").trim();
  const ticketTitle = String(task?.title ?? "").trim();
  const ticketLabel = [ticketNumber, ticketTitle].filter(Boolean).join(": ") || "(untitled ticket)";
  const description = plainText(task?.description_?.content);
  const draft = String(commentDraft ?? "").trim();
  return [
    `Apply this skill to the comment draft below using the ticket context.`,
    "",
    `Skill: ${name}`,
    "Skill instructions:",
    instructions || "(no skill instructions)",
    "",
    `Ticket: ${ticketLabel}`,
    "Ticket description:",
    description || "(empty)",
    "",
    "Comment draft:",
    draft || "(empty)",
  ].join("\n");
}
