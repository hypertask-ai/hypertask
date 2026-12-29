import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { createHash } from "node:crypto";
import type { Agent } from "@prisma/client";
import { NextRequest } from "next/server";
import { z } from "zod";
import { classifyAnswer, isBareOffOrder, isOffOrder, normalizeVisibleText, parseFlagChatRecord, parseSwitchQuestion } from "@/lib/flags/approvalWords";
import { noStore } from "@/lib/flags/http";
import {
  FEATURE_FLAG_KEYS,
  FEATURE_FLAG_MODES,
  FEATURE_FLAG_OWNER_USER_ID,
  FeatureFlagInputError,
  FeatureFlagApprovalError,
  defaultFeatureFlagMode,
  isFeatureEnabled,
  listFeatureFlagModes,
  setFeatureFlagMode,
  type FeatureFlagMode,
} from "@/lib/flags";
import { HTPR_8339_TEMPLATE_SWITCH_QUESTION_FLAG } from "@/lib/flags/definitions/htpr-8339-template-switch-question";
import { YPER4_801_MANAGER_LEASE_FLAG_SWITCH_FLAG } from "@/lib/flags/definitions/yper4-801-manager-lease-flag-switch";
import { isManagerClassAgentName, MANAGER_GRANT_HEADER, requireCurrentManagerGrant } from "@/lib/flags/managerLease";
import { undoesAgentOff } from "@/lib/flags/agentOffUndo";
import { FEATURE_FLAG_DEFINITIONS } from "@/lib/flags/definitions";
import { autoReleaseCommentsError, autoReleaseEligibilityError } from "@/lib/flags/autoRelease";
import { authorize } from "@/lib/flags/agentAuthorization";
import { lockCommentReactions } from "@/lib/mcp/comments/reactionLock";
import type { CommentId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { broadcastFeatureFlagsChange } from "@/lib/realtime/server";

const APPROVAL_REQUIRED_MESSAGE = "Needs a clear yes from Valentin within 7 days: his thumbs up on the switch question, his own comment on the ticket after exactly one switch question, or HT Product Lead's in-chat record of his exact words. Questions name the switch: Switch <flag-key> to <mode>";
const MODE_APPROVAL_WORDS: Record<FeatureFlagMode, string> = {
  OWNER_ONLY: "Only me",
  OWNER_AND_QA: "Owner + QA",
  EVERYONE: "Everyone",
  OFF: "Off",
};
const ownerRequestSchema = z.object({
  source: z.string().optional(),
  quote: z.string().max(1000).refine((quote) => !!normalizeVisibleText(quote)),
  requestedAt: z.string().datetime({ offset: true }).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/),
}).strict();
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const managerIdentitySelect = { displayName: true, userId: true, revokedAt: true } as const;

function isActiveOwnerManager(agent: Pick<Agent, keyof typeof managerIdentitySelect> | null): boolean {
  return agent !== null && isManagerClassAgentName(agent.displayName)
    && agent.userId === FEATURE_FLAG_OWNER_USER_ID && agent.revokedAt === null;
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await authorize(request);
    if (ctx instanceof Response) return ctx;
    const flags = await listFeatureFlagModes({ includeTicketTitles: true, includeLastChange: true, principal: { userId: ctx.user.id, agentId: ctx.agentId, teamScope: ctx.teamScope } });
    const key = request.nextUrl.searchParams.get("key");
    if (key !== null) {
      const flag = flags.find((flag) => flag.key === key);
      return flag ? noStore({ flag }) : noStore({ error: "Unknown feature flag" }, 404);
    }
    return noStore({ flags });
  } catch (error) {
    console.error("[feature-flags] MCP read failed", error);
    return noStore({ error: "Unable to load feature flags" }, 500);
  }

  })(request)
}

export async function PATCH(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await authorize(request);
    if (ctx instanceof Response) return ctx;
    const refusal = await requireAgentWriteRole(ctx);
    if (refusal) {
      refusal.headers.set("Cache-Control", "private, no-store");
      return refusal;
    }
    if (!request.headers.get("content-type")?.startsWith("application/json")) {
      return noStore({ error: "Content-Type must be application/json" }, 415);
    }
    const text = await request.text();
    if (text.length > 4096) return noStore({ error: "Request is too large" }, 413);
    const body = JSON.parse(text) as { key?: unknown; mode?: unknown; reason?: unknown; review?: unknown; failure?: unknown; ownerRequest?: unknown; qaPass?: unknown } | null;
    if (!body || Array.isArray(body) || typeof body.key !== "string"
      || typeof body.mode !== "string" || !FEATURE_FLAG_MODES.includes(body.mode as FeatureFlagMode)) {
      return noStore({ error: "Invalid feature flag" }, 400);
    }
    const evidenceKinds = ["reason", "review", "failure", "ownerRequest", "qaPass"].filter((field) => Object.hasOwn(body, field));
    if (evidenceKinds.length > 1) {
      return noStore({ error: "Provide only one evidence type" }, 400);
    }
    const usesReview = evidenceKinds[0] === "review";
    const usesFailure = evidenceKinds[0] === "failure";
    const usesQaPass = evidenceKinds[0] === "qaPass";
    if (usesReview) throw new FeatureFlagApprovalError("Review receipts cannot authorize a flag switch");
    const parsedAttestation = body.ownerRequest === undefined ? undefined : ownerRequestSchema.safeParse(body.ownerRequest);
    if (parsedAttestation && !parsedAttestation.success) {
      return noStore({ error: "Invalid ownerRequest" }, 400);
    }
    const attestation = parsedAttestation?.data;
    if (usesFailure) {
      if (typeof body.failure !== "string" || !body.failure.trim() || body.failure.length > 300) {
        return noStore({ error: "Failure must be a nonblank reason or URL (max 300 characters)" }, 400);
      }
      if (body.mode !== "OWNER_AND_QA") {
        throw new FeatureFlagApprovalError("A failure record can only hold a flag at Owner + QA");
      }
    }
    const source = usesQaPass ? body.qaPass : attestation ? attestation.source : body.reason;
    const link = typeof source === "string" && source.length <= 500
      ? /^https:\/\/app\.hypertask\.ai\/detail\/project-([1-9]\d{0,8})\/([1-9]\d{0,8})#comment-([1-9]\d{0,8})$/.exec(source)
      : null;
    const isDirectChatRequest = attestation !== undefined && attestation.source === undefined;
    if (!usesReview && !usesFailure && !isDirectChatRequest && !link) {
      return noStore({ error: "Reason must link to the approved ticket comment (#comment-<id>)" }, 400);
    }
    const agent = await prisma.agent.findUniqueOrThrow({
      where: { id: ctx.agentId as string },
      select: managerIdentitySelect,
    });
    const callerIsActiveOwnerManager = isActiveOwnerManager(agent);
    const switchReason = usesQaPass ? `ai-qa-pass:${body.qaPass}`
      : usesFailure ? `live-qa-failed:${body.failure}`
        : isDirectChatRequest ? `direct-chat:${agent.displayName}` : source as string;
    const requiresManagerGrant = !attestation && isManagerClassAgentName(agent.displayName)
      && await isFeatureEnabled(YPER4_801_MANAGER_LEASE_FLAG_SWITCH_FLAG, ctx.user.id);
    const managerGrant = request.headers.get(MANAGER_GRANT_HEADER);
    const flag = await setFeatureFlagMode(body.key, body.mode as FeatureFlagMode, {
      userId: ctx.user.id,
      agentId: ctx.agentId as string,
      agentName: agent.displayName,
      reason: switchReason,
      source: "api",
    }, async (tx) => {
      if (requiresManagerGrant) {
        await requireCurrentManagerGrant(tx, { agentId: ctx.agentId as string, grant: managerGrant });
      }
      if (usesQaPass) {
        const definition = FEATURE_FLAG_DEFINITIONS.find((flag) => flag.key === body.key);
        const stored = await tx.featureFlag.findUnique({ where: { key: body.key as string }, select: { mode: true, updatedAt: true } });
        const eligibilityError = autoReleaseEligibilityError(definition, stored?.mode ?? defaultFeatureFlagMode(body.key as string), body.mode as FeatureFlagMode);
        if (eligibilityError !== null) throw new FeatureFlagApprovalError(eligibilityError);
        if (!link) throw new FeatureFlagApprovalError("QA pass must link to a ticket comment");
        const commentId = Number(link[3]);
        const taskWhere = { projectId: Number(link[1]), uniqueIndex: Number(link[2]), status: { not: "Deleted" as const }, project: projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) };
        const approval = await tx.comment.findFirst({ where: { id: commentId, task: taskWhere }, select: { taskId: true } });
        if (!approval) throw new FeatureFlagApprovalError("QA pass comment is missing or inaccessible");
        recordAgentBoardScopeMiss(Number(link[1]), "write");
        await lockCommentReactions(tx, commentId as CommentId);
        const locked = await tx.$queryRaw<Array<{ id: number }>>`SELECT c.id FROM "Comment" c JOIN "Task" t ON t.id = c."taskId" WHERE c.id = ${commentId} AND t.id = ${approval.taskId} AND t."projectId" = ${Number(link[1])} FOR UPDATE`;
        if (!locked.length) throw new FeatureFlagApprovalError("QA pass comment is missing");
        const commentSelect = {
          id: true, text: true, commentText: true, creatorId: true, agentId: true, agentDisplayName: true,
          editedAt: true, editedByUserId: true, editedByAgentId: true, createdAt: true, taskId: true,
        } as const;
        const comment = await tx.comment.findFirst({
          relationLoadStrategy: "join",
          where: { id: commentId, editedAt: null, task: taskWhere },
          select: { ...commentSelect, task: { select: { id: true, section: true, blockerCommentId: true, waitingOnUserId: true, waitingOnAgentId: true } } },
        });
        if (!comment) throw new FeatureFlagApprovalError("Link an unedited QA pass comment");
        const laterComments = await tx.comment.findMany({
          where: { taskId: comment.taskId, OR: [
            { createdAt: { gt: comment.createdAt } },
            { createdAt: comment.createdAt, id: { gt: comment.id } },
          ] },
          select: commentSelect,
        });
        const laterChange = await tx.featureFlagChange.findFirst({
          where: { key: body.key as string, createdAt: { gt: comment.createdAt } }, select: { id: true },
        });
        const commentsError = autoReleaseCommentsError({ flagKey: body.key as string, projectId: Number(link[1]), uniqueIndex: Number(link[2]),
          task: comment.task, comment, commentWords: normalizeVisibleText(comment.text || comment.commentText || ""),
          laterComments, hasLaterFlagChange: !!laterChange, ownerUserId: FEATURE_FLAG_OWNER_USER_ID,
          shippedOn: definition?.shippedOn, storedUpdatedAt: stored?.updatedAt ?? null });
        if (commentsError !== null) throw new FeatureFlagApprovalError(commentsError);
        console.info("[feature-flags] approval", JSON.stringify({ key: body.key, mode: body.mode, kind: "ai-qa-pass", approvalCommentId: comment.id }));
        return;
      }
      if (usesFailure) {
        const stored = await tx.featureFlag.findUnique({ where: { key: body.key as string }, select: { mode: true } });
        if (!stored && !(FEATURE_FLAG_KEYS as readonly string[]).includes(body.key as string)) return;
        const current = stored?.mode ?? defaultFeatureFlagMode(body.key as string);
        if (current === body.mode) {
          throw new FeatureFlagApprovalError("Flag is already in that mode");
        }
        if (current !== "EVERYONE") {
          throw new FeatureFlagApprovalError("A failure hold only narrows a flag that is on for everyone");
        }
        return;
      }
      const now = Date.now();
      const requestedAt = attestation ? new Date(attestation.requestedAt) : null;
      if (attestation && requestedAt) {
        if (!callerIsActiveOwnerManager || requestedAt.getTime() > now || requestedAt.getTime() < now - WEEK_MS
          || classifyAnswer(normalizeVisibleText(attestation.quote)) === "no") {
          throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
        }
        const latest = await tx.featureFlagChange.findFirst({
          where: { key: body.key as string, createdAt: { gt: requestedAt } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { newMode: true },
        });
        if (latest && latest.newMode !== body.mode) {
          throw new FeatureFlagApprovalError("A later flag change supersedes this request");
        }
      }
      const recordOwnerRequest = async (request: { quote: string; source?: string }, requestTime: Date) => {
        await tx.logs.create({ data: { type: "Board", status: "Normal", LoggedById: ctx.user.id,
          log: JSON.stringify({ event: "flag_owner_request", key: body.key, mode: body.mode,
            agentId: ctx.agentId, source: request.source ?? "direct-chat", reason: switchReason,
            requestedAt: requestTime.toISOString(),
            quoteSha256: createHash("sha256").update(request.quote).digest("hex") }) } });
      };
      if (attestation && requestedAt && isDirectChatRequest) {
        await recordOwnerRequest(attestation, requestedAt);
        return;
      }
      if (!link) throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
      const commentId = Number(link[3]);
      const projectAccessWhere = projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope);
      if (!attestation && await undoesAgentOff(tx, {
        key: body.key as string,
        mode: body.mode as FeatureFlagMode,
        commentId,
        projectId: Number(link[1]),
        uniqueIndex: Number(link[2]),
        projectAccessWhere,
      })) return;
      const approval = await tx.comment.findFirst({
        where: { id: commentId, task: { projectId: Number(link[1]), uniqueIndex: Number(link[2]), status: { not: "Deleted" }, project: projectAccessWhere } },
        select: { taskId: true },
      });
      if (!approval) throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
      recordAgentBoardScopeMiss(Number(link[1]), "write");
      await lockCommentReactions(tx, commentId as CommentId);
      const locked = await tx.$queryRaw<Array<{ id: number }>>`SELECT c.id FROM "Comment" c JOIN "Task" t ON t.id = c."taskId" WHERE c.id = ${commentId} AND t.id = ${approval.taskId} AND t."projectId" = ${Number(link[1])} FOR UPDATE`;
      if (!locked.length) throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
      await tx.$queryRaw`SELECT id FROM "Reaction" WHERE "commentId" = ${commentId} FOR UPDATE`;
      const commentSelect = {
        id: true, text: true, commentText: true, creatorId: true, agentId: true,
        agentDisplayName: true, editedAt: true, editedByUserId: true, editedByAgentId: true,
        createdAt: true, taskId: true,
      } as const;
      const comment = await tx.comment.findFirst({
        where: {
          id: commentId,
          editedAt: null,
          task: { projectId: Number(link[1]), uniqueIndex: Number(link[2]), status: { not: "Deleted" }, project: projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
        },
        select: {
          ...commentSelect,
          reactions: { where: {
            userId: FEATURE_FLAG_OWNER_USER_ID, agentId: null, agentDisplayName: null, isDeleted: false,
            unified: { startsWith: "1f44d" },
            createdAt: { gte: new Date(now - WEEK_MS) },
          }, select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
        },
      });
      if (!comment) throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
      const words = normalizeVisibleText(comment.text || comment.commentText || "");
      const unedited = comment.editedAt === null && comment.editedByUserId === null && comment.editedByAgentId === null;
      const human = unedited && comment.creatorId === FEATURE_FLAG_OWNER_USER_ID
        && comment.agentId === null && comment.agentDisplayName === null;
      const isManagerRecord = async () => unedited && comment.creatorId === FEATURE_FLAG_OWNER_USER_ID
        && comment.agentId !== null
        && isActiveOwnerManager(await tx.agent.findUnique({ where: { id: comment.agentId }, select: managerIdentitySelect }));
      if (attestation && requestedAt) {
        if ((!human && !(await isManagerRecord())) || requestedAt > comment.createdAt
          || !words.includes(normalizeVisibleText(attestation.quote))
          || (human && classifyAnswer(words) === "no")) {
          throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
        }
        const laterComments = await tx.comment.findMany({
          where: { taskId: comment.taskId, creatorId: FEATURE_FLAG_OWNER_USER_ID, agentId: null,
            agentDisplayName: null, ...(human ? { OR: [
              { createdAt: { gt: comment.createdAt } },
              { createdAt: comment.createdAt, id: { gt: comment.id } },
            ] } : { createdAt: { gte: requestedAt } }) },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: commentSelect,
        });
        const withdrawal = laterComments.find((later) => classifyAnswer(normalizeVisibleText(later.text || later.commentText || "")) === "no");
        if (withdrawal) throw new FeatureFlagApprovalError(`Valentin said no after that approval (comment ${withdrawal.id})`);
        await recordOwnerRequest(attestation, requestedAt);
        return;
      }
      const templateQuestionAllowed = await isFeatureEnabled(HTPR_8339_TEMPLATE_SWITCH_QUESTION_FLAG, ctx.user.id);
      const answer = classifyAnswer(words);
      if (human && answer === "no") {
        throw new FeatureFlagApprovalError(`Valentin said no on comment ${comment.id}; no switch`);
      }
      let switches = parseSwitchQuestion(words, templateQuestionAllowed);
      let kind: "thumbs-up" | "ticket-yes" | "chat-record";
      let questionCommentIds = [comment.id];
      let approvedAt = comment.createdAt;
      if (unedited && comment.reactions.length && switches) {
        kind = "thumbs-up";
        approvedAt = comment.reactions[0].createdAt;
      } else {
        const fresh = comment.createdAt.getTime() >= now - WEEK_MS;
        let chatSwitchText = "";
        let chatQuote = "";
        let chatTail = "";
        if (human && fresh && answer === "yes") {
          kind = "ticket-yes";
        } else {
          const record = parseFlagChatRecord(comment.text || comment.commentText || "");
          const recordDate = record ? Date.parse(`${record.date}T00:00:00.000Z`) : NaN;
          if (!callerIsActiveOwnerManager || !fresh || !(await isManagerRecord()) || !record || !Number.isFinite(recordDate)
            || new Date(recordDate).toISOString().slice(0, 10) !== record.date
            || recordDate > now || recordDate < now - WEEK_MS
            || (classifyAnswer(record.quote) !== "yes" && !(body.mode === "OFF" && isOffOrder(record.quote)))) {
            throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
          }
          kind = "chat-record";
          approvedAt = new Date(recordDate);
          chatQuote = record.quote;
          chatTail = record.tail;
          chatSwitchText = `${record.quote} ${record.tail}`.trim();
        }
        if (/^[\s\p{P}]*$/u.test(chatTail)) chatTail = "";
        if (kind === "chat-record" && chatSwitchText) {
          if (classifyAnswer(chatQuote) !== "yes" && !isBareOffOrder(chatQuote)) {
            throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
          }
          switches = parseSwitchQuestion(chatSwitchText, false);
          if (!switches && chatTail) throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
        }
        if (kind !== "chat-record" || !switches) {
          const beforeApproval = { OR: [
            { createdAt: { lt: comment.createdAt } },
            { createdAt: comment.createdAt, id: { lt: comment.id } },
          ] };
          const previous = await tx.comment.findFirst({
            where: {
              taskId: comment.taskId, creatorId: FEATURE_FLAG_OWNER_USER_ID, agentId: null, agentDisplayName: null,
              ...beforeApproval,
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, createdAt: true },
          });
          const window = {
            taskId: comment.taskId,
            createdAt: { gte: new Date(comment.createdAt.getTime() - WEEK_MS) },
            ...beforeApproval,
            ...(previous ? { AND: [{ OR: [
              { createdAt: { gt: previous.createdAt } },
              { createdAt: previous.createdAt, id: { gt: previous.id } },
            ] }] } : {}),
          };
          const candidates = (await tx.comment.findMany({
            where: window, orderBy: { id: "asc" }, select: commentSelect,
          })).filter((candidate) => parseSwitchQuestion(normalizeVisibleText(candidate.text || candidate.commentText || ""), templateQuestionAllowed));
          for (const candidate of candidates) {
            await tx.$queryRaw`SELECT id FROM "Comment" WHERE id = ${candidate.id} ORDER BY id FOR UPDATE`;
          }
          const questions = (await tx.comment.findMany({
            where: { ...window, id: { in: candidates.map((candidate) => candidate.id) } },
            orderBy: { id: "asc" }, select: commentSelect,
          })).filter((candidate) => parseSwitchQuestion(normalizeVisibleText(candidate.text || candidate.commentText || ""), templateQuestionAllowed));
          if (questions.length !== 1) {
            throw new FeatureFlagApprovalError("Ambiguous or missing question: Valentin's yes must follow exactly one switch question; ask him to thumbs-up the one he means");
          }
          const question = questions[0];
          if (question.editedAt !== null || question.editedByUserId !== null || question.editedByAgentId !== null) {
            throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
          }
          switches = parseSwitchQuestion(normalizeVisibleText(question.text || question.commentText || ""), templateQuestionAllowed);
          questionCommentIds = [question.id];
        }
      }
      if (!switches || switches.get(body.key as string) !== MODE_APPROVAL_WORDS[body.mode as FeatureFlagMode]) {
        throw new FeatureFlagApprovalError(APPROVAL_REQUIRED_MESSAGE);
      }
      const laterComments = await tx.comment.findMany({
        where: {
          taskId: comment.taskId, creatorId: FEATURE_FLAG_OWNER_USER_ID, agentId: null, agentDisplayName: null,
          ...(kind === "chat-record" ? { createdAt: { gte: approvedAt } }
            : kind === "thumbs-up" ? { createdAt: { gt: approvedAt } } : { OR: [
            { createdAt: { gt: approvedAt } },
            { createdAt: approvedAt, id: { gt: comment.id } },
          ] }),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: commentSelect,
      });
      const withdrawal = laterComments.find((later) => classifyAnswer(normalizeVisibleText(later.text || later.commentText || "")) === "no");
      if (withdrawal) {
        throw new FeatureFlagApprovalError(`Valentin said no after that approval (comment ${withdrawal.id})`);
      }
      console.info("[feature-flags] approval", JSON.stringify({
        key: body.key, mode: body.mode, kind, approvalCommentId: comment.id,
        questionCommentIds, verdict: "yes", classifier: "v1",
      }));
    });
    const previousMode = flag.lastChange
      ? flag.lastChange.oldMode ?? defaultFeatureFlagMode(body.key)
      : flag.mode;
    await broadcastFeatureFlagsChange().catch((error) =>
      console.warn("[feature-flags] realtime broadcast failed", error),
    );
    return noStore({ flag, previousMode });
  } catch (error) {
    if (error instanceof FeatureFlagApprovalError) {
      return noStore({ error: error.message }, 403);
    }
    if (error instanceof SyntaxError || error instanceof FeatureFlagInputError) {
      return noStore(
        { error: error instanceof FeatureFlagInputError ? error.message : "Invalid JSON" },
        400,
      );
    }
    console.error("[feature-flags] MCP update failed", error);
    return noStore({ error: "Unable to update feature flag" }, 500);
  }

  })(request)
}
