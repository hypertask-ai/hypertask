import type { AgentId, CommentId, ProjectId, UserId } from "@/lib/ids";
import { classifyAnswer, normalizeVisibleText, parseSwitchQuestion } from "./approvalWords";
import type { FeatureFlagDefinition } from "./definitions";

export const AUTO_RELEASE_BLOCKED_SECTIONS = new Set(["Backlog", "UX needed", "UX Sign-off", "Valentin Review", "Agent Blocked (Infra)"]);

export function autoReleaseEligibilityError(definition: FeatureFlagDefinition | undefined, currentMode: string, targetMode: string): string | null {
  if (targetMode !== "EVERYONE") return "Human approval required: AI auto-release only switches to Everyone";
  if (currentMode !== "OWNER_AND_QA") return "Human approval required: flag must already be on for Owner + QA";
  if (!definition?.releaseRisk) return "Human approval required: flag has no release risk classification";
  if (definition.releaseRisk.highRisk) return `Human approval required: ${definition.releaseRisk.highRisk} is high risk`;
  if (definition.releaseRisk.risk !== "none" && definition.releaseRisk.risk !== "small") {
    return "Human approval required: major new features cannot auto-release";
  }
  return null;
}

const PASS_PHRASE = /qa pass\b|qa \(pass\)|pass: live|passed live|verified live|live check.*pass|live checks? passed|live qa passed|live verification passed/i;
const NEGATION = /\b(?:no|not|never|don't|dont|didn't|didnt|can't|cant|cannot|couldn't|couldnt|won't|wont|unable|without|unverified|untested)\b/i;
const NEGATED_QA = /\b(?:no|not|never|don't|dont|didn't|didnt|can't|cant|cannot|couldn't|couldnt|won't|wont|unable|without)\b[^.!?\n;]{0,40}\b(?:qa|pass(?:ed)?|verif(?:y|ied)|live\s+check)/i;

export function isQaFailureOrHold(words: string): boolean {
  return /qa failed|independent .* failed|\bfail(?:ed)?\b|\breopened\b|needs changes|not ready|blocked:|stays? (?:restricted|held|owner \+ qa)|not correct/i.test(words)
    || /\b(?:regression|broken|breaks|bug|crash(?:es|ed|ing)?|revert(?:ed|ing)?|rollback|rolled back)\b/i.test(words)
    || /\b(?:pending|needed|required|scheduled|waiting|before|until|still|not yet|todo|planned|upcoming|will\s+(?:check|verify|run|test)|needs\s+(?:qa|check|review)|must\s+pass|should\s+pass)\b/i.test(words)
    || NEGATED_QA.test(words)
    || classifyAnswer(words) === "no";
}

export function isQaPassEvidence(words: string): boolean {
  if (isQaFailureOrHold(words) || /\bquestion\s*:/i.test(words) || parseSwitchQuestion(words, true)) return false;
  return words.split(/[.!?\n;]+/).some((clause) => PASS_PHRASE.test(clause) && !NEGATION.test(clause));
}

type ReleaseComment = {
  text: string | null; commentText: string | null; creatorId: UserId | number | null;
  agentId: AgentId | string | null; agentDisplayName: string | null;
  createdAt: Date; editedAt: Date | null; editedByUserId: UserId | number | null; editedByAgentId: AgentId | string | null;
};

export function autoReleaseCommentsError({ flagKey, projectId, uniqueIndex, task, comment, commentWords, laterComments, hasLaterFlagChange, ownerUserId, shippedOn, storedUpdatedAt }: {
  flagKey: string; projectId: ProjectId | number; uniqueIndex: number;
  task: { section: string; blockerCommentId: CommentId | number | null; waitingOnUserId: UserId | number | null; waitingOnAgentId: AgentId | string | null };
  comment: ReleaseComment; commentWords: string; laterComments: readonly ReleaseComment[];
  hasLaterFlagChange: boolean; ownerUserId: UserId | number; shippedOn?: string; storedUpdatedAt?: Date | null;
}): string | null {
  const ticket = /^htpr-(\d+)-/.exec(flagKey);
  const ownTicket = ticket ? projectId === 15 && uniqueIndex === Number(ticket[1])
    : new RegExp(`(?:^|[^a-z0-9-])${flagKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9-])`, "i").test(commentWords);
  if (!ownTicket) return "Human approval required: QA pass comment must be on the flag's own ticket";
  if (AUTO_RELEASE_BLOCKED_SECTIONS.has(task.section) || task.blockerCommentId !== null || task.waitingOnUserId !== null || task.waitingOnAgentId !== null) {
    return "Human approval required: ticket is blocked or waiting for review";
  }
  if (comment.editedAt !== null || comment.editedByUserId !== null || comment.editedByAgentId !== null || !isQaPassEvidence(commentWords)) {
    return "Human approval required: link an unedited live QA pass comment";
  }
  if (shippedOn !== undefined && !(comment.createdAt.getTime() >= Date.parse(`${shippedOn}T00:00:00.000Z`))) {
    return "Human approval required: QA pass comment predates this flag's deployment";
  }
  if (storedUpdatedAt && comment.createdAt.getTime() < storedUpdatedAt.getTime()) {
    return "Human approval required: QA pass comment predates this flag's latest state";
  }
  if (hasLaterFlagChange) return "Human approval required: a later flag change supersedes this QA pass";
  for (const later of laterComments) {
    const words = normalizeVisibleText(later.text || later.commentText || "");
    if (later.creatorId === ownerUserId && later.agentId === null && later.agentDisplayName === null && classifyAnswer(words) !== "yes") {
      return "Human approval required: Valentin commented after this QA pass";
    }
    if (isQaFailureOrHold(words) || /\bquestion\s*:/i.test(words) || parseSwitchQuestion(words, true)) {
      return "Human approval required: a later comment reports a failure, hold, or switch question";
    }
  }
  return null;
}
