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

function plainText(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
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
