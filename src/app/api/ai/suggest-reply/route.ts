import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { reportError } from "@/lib/errors/reportError";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { NextRequest, NextResponse } from "next/server";
import { generateText } from "ai";
import { z } from "zod";

import { Status } from "@prisma/client";

import prisma from "@/lib/prisma";
import {
  errorMessage,
  getCurrentUserFromCookies,
  selectTaskWriterModel,
} from "@/app/api/ai/_lib/editorAi";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { configureAiModelUsage } from "@/app/api/ai/_lib/modelProvider";
import { warnIfAllowanceRefused } from "@/app/api/ai/_lib/allowanceRefusal";
import type { ProjectId, TaskId, UserId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const suggestReplyRequestSchema = z.object({
  taskId: z.coerce.number().int().positive(),
});

const MAX_DESCRIPTION_CHARS = 6000;
const MAX_COMMENT_CHARS = 1500;
const MAX_COMMENTS = 30;

function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clamp(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…(truncated)`;
}

const ALLOWED_REPLY_TAGS = new Set([
  "p", "ul", "ol", "li", "strong", "em", "code", "br", "a",
]);

function sanitizeReplyHtml(html: string): string {
  return html
    .replace(
      /<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      ""
    )
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*\/?\s*>/gi, "")
    .replace(/<\/?\s*([a-zA-Z0-9]+)([^>]*)>/g, (match, rawTag: string, attrs: string) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_REPLY_TAGS.has(tag)) return "";
      if (match.startsWith("</")) return `</${tag}>`;
      if (tag === "a") {
        const href = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
        const url = (href?.[2] ?? href?.[3] ?? href?.[4] ?? "").trim();
        if (/^https?:\/\//i.test(url)) {
          return `<a href="${url.replace(/"/g, "&quot;")}">`;
        }
        return "<a>";
      }
      return `<${tag}>`;
    });
}

type ReplyContext = Awaited<ReturnType<typeof fetchReplyContext>>;

async function fetchReplyContext(taskId: TaskId | number, userId: UserId | number) {
  return prisma.task.findFirst({
    relationLoadStrategy: "join",
    where: {
      id: taskId,
      status: { in: [Status.Normal, Status.Archive] },
      project: getProjectWhere(userId),
    },
    select: {
      id: true,
      title: true,
      description: true,
      section: true,
      ticketNumber: true,
      dueDate: true,
      projectId: true,
      project: { select: { id: true, title: true } },
      assignees: {
        select: {
          user: { select: { displayName: true } },
          agent: { select: { displayName: true } },
        },
      },
      comments: {
        orderBy: { createdAt: "desc" },
        take: MAX_COMMENTS,
        select: {
          commentText: true,
          text: true,
          createdAt: true,
          agentDisplayName: true,
          creator: { select: { displayName: true } },
          agent: { select: { displayName: true } },
        },
      },
    },
  });
}

async function generateSuggestion(task: NonNullable<ReplyContext>, userId: UserId) {
  const comments = [...task.comments].reverse();
  const commentTranscript = comments.length
    ? comments
        .map((comment) => {
          const author =
            comment.agent?.displayName ??
            comment.agentDisplayName ??
            comment.creator?.displayName ??
            "Unknown";
          const text = clamp(
            comment.commentText || htmlToPlainText(comment.text),
            MAX_COMMENT_CHARS
          );
          return `[${comment.createdAt.toISOString()}] ${author}: ${text}`;
        })
        .join("\n")
    : "(no comments yet)";

  const assignees = task.assignees
    .map((a) => a.user?.displayName ?? a.agent?.displayName)
    .filter(Boolean)
    .join(", ");

  const prompt = renderPrompt("suggest-reply-context-1", (task.title), (task.ticketNumber ? `- Ticket: ${task.ticketNumber}` : ""), (task.project.title), (task.section || "Unknown"), (assignees ? `- Assignees: ${assignees}` : "- Assignees: none"), (task.dueDate ? `- Due date: ${task.dueDate.toISOString().slice(0, 10)}` : ""), (clamp(htmlToPlainText(task.description), MAX_DESCRIPTION_CHARS) || "(empty)"), (commentTranscript));

  const selected = await selectTaskWriterModel({
    projectId: task.projectId as ProjectId,
    userId,
    feature: "suggest-reply",
  });
  configureAiModelUsage(selected.model, {
    userId,
    teamId: selected.teamId,
    projectId: task.projectId as ProjectId,
    taskId: task.id as TaskId,
    provider: selected.usageProvider,
    feature: "suggest-reply",
    reasoningFeature: "task-writer",
  });
  const { text } = await generateText({
    experimental_download: downloadWithoutBrotli,
    model: selected.model,
    providerOptions: selected.providerOptions,
    ...selected.settings,
    prompt,
  });

  const rawHtml = text
    .trim()
    .replace(/^```(?:html)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  return sanitizeReplyHtml(rawHtml);
}

export async function POST(request: NextRequest) {
  const cookieUser = await getCurrentUserFromCookies();
  if (!cookieUser?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let taskId: TaskId | number;
  try {
    const body = suggestReplyRequestSchema.parse(await request.json());
    taskId = body.taskId;
  } catch (error) {
    return NextResponse.json(
      { error: `Invalid request: ${errorMessage(error)}` },
      { status: 400 }
    );
  }

  try {
    const task = await fetchReplyContext(taskId, cookieUser.id);
    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    const safeHtml = await generateSuggestion(task, cookieUser.id as UserId);

    if (!safeHtml) {
      return NextResponse.json(
        { error: "The model returned an empty suggestion" },
        { status: 502 }
      );
    }

    return NextResponse.json({ html: safeHtml });
  } catch (error) {
    const allowanceMessage = warnIfAllowanceRefused(error, "ai/suggest-reply");
    if (allowanceMessage) return NextResponse.json({ error: allowanceMessage }, { status: 429 });
    await reportError({
      message: "AI request failed",
      url: "/api/ai/suggest-reply",
      source: "handled",
      fingerprintKey: "ai-request:/api/ai/suggest-reply:request",
      extra: { stage: "request" },
    });
    console.error("[ai/suggest-reply] request failed");
    return NextResponse.json(
      { error: `Failed to generate suggestion: ${errorMessage(error)}` },
      { status: 500 }
    );
  }
}
