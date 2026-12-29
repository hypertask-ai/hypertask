import { createHash } from "node:crypto";
import type { Comment, Team } from "@prisma/client";
import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { warnIfAllowanceRefused } from "@/app/api/ai/_lib/allowanceRefusal";
import {
  resolveAiModel as resolveLegacyAiModel,
  configureAiModelUsage,
  providerOptionsForAiModel,
  aiUsageProviderForCredential,
} from "@/app/api/ai/_lib/modelProvider";
import {
  getAiDefaultModelContext,
  resolveAutomaticAiModel,
  getTeamGatewayApiKey,
} from "@/app/api/ai/_lib/byokKeys";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { generateText } from "ai";

import { convertHtmlToText } from "@/app/api/ai/_lib/taskContent";
import { resolveSystemModel } from "@/app/api/ai/_lib/systemModelLadder";
import type { AgentId, CommentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { findSharedAiAllowanceError } from "@/app/api/ai/_lib/allowanceError";

type SummaryComment = Pick<Comment, "id" | "text" | "summary" | "summaryTextHash" | "activity"> & {
  creatorId: UserId | null;
  agentId: AgentId | null;
  task: {
    id: TaskId;
    userId: UserId;
    projectId: ProjectId;
    project: { teamId: TeamId | null; team: Pick<Team, "aiProviderSettings"> | null };
  };
};

export const OPEN_QUESTION_SUMMARY_RULES = `
- Keep open questions open: a question the comment asks but does not answer stays a question in the TL;DR, for example "Open: what evidence would show the check passed?". Never answer it.
- State only what the comment states. Never add an answer, decision, owner, date, or fact the comment did not state.`;

export function applyOpenQuestionSummaryRules(instructions: string, enabled: boolean) {
  return enabled ? `${instructions}${OPEN_QUESTION_SUMMARY_RULES}` : instructions;
}

export function getCommentSummaryTargetLines(wordCount: number) {
  return Math.min(6, Math.max(1, Math.floor(wordCount / 120)));
}

export async function generateAndStoreCommentSummary(commentId: CommentId) {
  let allowanceFallbacksEnabled = false;
  try {
    const comment = await prisma.comment.findUnique({
      relationLoadStrategy: "join",
      where: { id: commentId },
      select: {
        id: true,
        text: true,
        summary: true,
        summaryTextHash: true,
        activity: true,
        creatorId: true,
        agentId: true,
        task: {
          select: {
            id: true,
            userId: true,
            projectId: true,
            project: {
              select: {
                teamId: true,
                team: { select: { aiProviderSettings: true } },
              },
            },
          },
        },
      },
    }) as SummaryComment | null;

    if (!comment) return null;

    const text = convertHtmlToText(comment.text);
    const wordCount = text ? text.split(/\s+/).length : 0;

    if (comment.activity !== null || wordCount < 120) {
      if (comment.summary !== null) {
        await prisma.comment.updateMany({
          where: { id: comment.id, text: comment.text },
          data: { summary: null },
        });
      }
      return null;
    }

    const summaryTextHash = createHash("sha256").update(comment.text).digest("hex");
    if (comment.summary && comment.summaryTextHash === summaryTextHash) {
      return comment.summary;
    }

    allowanceFallbacksEnabled = true;
    const targetLines = getCommentSummaryTargetLines(wordCount);
    const [contextRead, gatewayKeyRead] = await Promise.allSettled([
      typeof getAiDefaultModelContext === "function" ? getAiDefaultModelContext({ trustedTeamId: comment.task.project.teamId, userId: comment.creatorId as UserId | null ?? comment.task.userId as UserId }) : { haiku55Enabled: false, byok: undefined },
      getTeamGatewayApiKey({ trustedTeamId: comment.task.project.teamId }),
    ]);
    if (contextRead.status === "rejected") throw contextRead.reason;
    const defaultContext = contextRead.value;
    const systemModel = resolveSystemModel(
      "summaries",
      comment.task.project.team?.aiProviderSettings,
      defaultContext.haiku55Enabled,
      defaultContext,
    );
    if (!systemModel) return null;
    if (gatewayKeyRead.status === "rejected") throw gatewayKeyRead.reason;
    const gatewayApiKey = gatewayKeyRead.value;
    const haikuByok = systemModel.model === "anthropic/claude-haiku-5.5" ? defaultContext.byok : undefined;
    const model = defaultContext.haiku55Enabled ? resolveAutomaticAiModel(haikuByok?.provider === "claude" ? "claude" : haikuByok?.provider === "openrouter" ? "openrouter" : "gateway", haikuByok?.provider === "claude" ? "claude-haiku-5-5" : systemModel.model, haikuByok?.credential ?? gatewayApiKey, { haiku55Enabled: defaultContext.haiku55Enabled, lookup: { trustedTeamId: comment.task.project.teamId, projectId: comment.task.projectId as ProjectId, userId: comment.creatorId as UserId | null ?? comment.task.userId as UserId }, feature: "summary" }) : resolveLegacyAiModel("gateway", systemModel.model, gatewayApiKey);
    configureAiModelUsage(model, {
      userId: comment.creatorId ?? comment.task.userId,
      teamId: comment.task.project.teamId,
      projectId: comment.task.projectId,
      taskId: comment.task.id,
      agentId: comment.agentId,
      provider: haikuByok ? aiUsageProviderForCredential(haikuByok.provider, haikuByok.credential) : systemModel.provider,
      feature: "summary",
      reasoningFeature: "tldr",
    });
    const result = await generateText({
      experimental_download: downloadWithoutBrotli,
      model,
      instructions: applyOpenQuestionSummaryRules(renderPrompt("comment-summaries-instructions-1", (targetLines === 1
    ? "Output exactly one plain single sentence. Do not add a bullet marker."
    : `Output exactly ${targetLines} markdown bullets using "- ".`)), true),
      prompt: `SOURCE DATA:
<comment>
${text}
</comment>

TL;DR:`,
      maxRetries: 2,
      maxOutputTokens: targetLines * 160,
      providerOptions: providerOptionsForAiModel(model, "summary", {
        teamId: comment.task.project.teamId,
        projectId: comment.task.projectId,
        userId: comment.creatorId,
      }),
    });
    const summary = result.text.trim();

    if (!summary) return null;
    if (result.finishReason === "length") return null;

    const stored = await prisma.comment.updateMany({
      where: { id: comment.id, text: comment.text },
      data: { summary, summaryTextHash },
    });

    return stored.count > 0 ? summary : null;
  } catch (error) {
    if (allowanceFallbacksEnabled && warnIfAllowanceRefused(error, "commentSummaries")) return null;
    if (findSharedAiAllowanceError(error)) {
      return null;
    }
    console.error("[commentSummaries] failed to generate summary:", error);
    return null;
  }
}
