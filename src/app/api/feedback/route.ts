import { z } from "zod";
import { userIdSchema } from "@/lib/identity";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { IUser } from "@/models/model";
import { broadcastInboxChange } from "@/lib/realtime/server";
import { escapeHtml } from "@/utils/htmlEscape";
import assigneesAssign from "@/utils/controllers/assignees/assign";
import { createProvisionedTaskCore } from "@/utils/controllers/tasks/createTaskCore";
import { HYPERTASKS_STORAGE_PUBLIC_BASE_URL } from "@/lib/storage/hypertasksS3";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_8887_FEEDBACK_BRAIN_TAG_FLAG } from "@/lib/flags/keys";
import { NextRequest, NextResponse } from "next/server";

const FEEDBACK_PROJECT_ID = 15;
const FEEDBACK_SECTION_ID = 4389;
const FEEDBACK_LABEL_VALUE = "user-feedback";
const BRAIN_LABEL_VALUE = "brain-medium";
const FEEDBACK_PRIORITY_INDEX = 1;
const MAX_FEEDBACK_LENGTH = 5000;
const MAX_FEEDBACK_HTML_LENGTH = 20000;
const MAX_TITLE_LENGTH = 80;
const MAX_CONTEXT_LENGTH = 300;
const FEEDBACK_KINDS = ["Bug", "Idea", "Question", "Praise"] as const;
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif"];
const IMAGE_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
];

const contextFields = ["pathname", "pageTitle", "userAgent", "appVersion", "screenshotUrl"] as const;
const contextError = "Feedback context fields must be strings up to 300 characters";
const contextFieldSchema = z.string({ error: contextError })
  .max(MAX_CONTEXT_LENGTH, { error: contextError }).optional();
const feedbackSchema = z.preprocess(
  (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {},
  z.object({
    notify: z.boolean({ error: "Notify must be a boolean" }).default(true),
    text: z.preprocess(
      (value) => typeof value === "string" ? value : "",
      z.string().trim().superRefine((text, ctx) => {
        const isHtml = text.startsWith("<");
        const maxLength = isHtml ? MAX_FEEDBACK_HTML_LENGTH : MAX_FEEDBACK_LENGTH;
        if ((isHtml ? isEmptyFeedbackHtml(text) : !text) || text.length > maxLength) {
          ctx.addIssue({ code: "custom", message: `Feedback must be between 1 and ${maxLength} characters` });
        }
      })
    ),
    pathname: contextFieldSchema,
    pageTitle: contextFieldSchema,
    userAgent: contextFieldSchema,
    appVersion: contextFieldSchema,
    screenshotUrl: contextFieldSchema,
    kind: z.preprocess((value) => value ?? "Bug", z.enum(FEEDBACK_KINDS, { error: "Invalid feedback kind" })),
  })
);

type FeedbackContext = {
  pathname?: string;
  pageTitle?: string;
  userAgent?: string;
  appVersion?: string;
  screenshotUrl?: string;
};

function isOwnStorageUrl(value: string) {
  try {
    const url = new URL(value);
    const storageUrl = new URL(HYPERTASKS_STORAGE_PUBLIC_BASE_URL);
    const storagePath = storageUrl.pathname.replace(/\/+$/, "");
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.host === storageUrl.host &&
      (!storagePath || url.pathname.startsWith(`${storagePath}/`)) &&
      IMAGE_EXTENSIONS.some((extension) =>
        url.pathname.toLowerCase().endsWith(extension)
      )
    );
  } catch {
    return false;
  }
}

async function servesAnImage(value: string) {
  try {
    const response = await fetch(value, {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const contentType = (response.headers.get("content-type") || "")
      .toLowerCase()
      .split(";")[0]
      .trim();
    return response.ok && IMAGE_CONTENT_TYPES.includes(contentType);
  } catch {
    return false;
  }
}

function sanitizeFeedbackHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)(\s*=\s*)("|')\s*javascript:[^"']*\3/gi, '$1$2$3#$3');
}

function isEmptyFeedbackHtml(html: string): boolean {
  return html.replace(/<p>\s*<\/p>/gi, "").trim().length === 0;
}

function feedbackDescription(
  text: string,
  isHtml: boolean,
  user: { id: number; displayName: string | null; email: string },
  context: FeedbackContext
) {
  const body = isHtml
    ? sanitizeFeedbackHtml(text)
    : text
        .split(/\r\n?|\n/)
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join("");
  const displayName = user.displayName?.trim() || "Unknown user";
  const contextItems = [
    ["Page", context.pathname],
    ["Title", context.pageTitle],
    ["User agent", context.userAgent],
    ["App version", context.appVersion],
  ].filter((item): item is [string, string] => Boolean(item[1]));
  const contextBlock = contextItems.length
    ? `<p><strong>Context:</strong></p><ul>${contextItems
        .map(
          ([label, value]) =>
            `<li><strong>${label}:</strong> ${escapeHtml(value)}</li>`
        )
        .join("")}</ul>`
    : "";
  const screenshot = context.screenshotUrl
    ? `<p><a href="${escapeHtml(context.screenshotUrl)}">Screenshot</a></p>`
    : "";

  return `${body}<p><strong>From:</strong> ${escapeHtml(displayName)} (${escapeHtml(user.email)}) — userId ${user.id}</p>${contextBlock}${screenshot}`;
}

async function labelIdFor(value: string) {
  const existing = await prisma.label.findFirst({
    where: { projectId: FEEDBACK_PROJECT_ID, value },
    select: { id: true },
  });
  return (
    existing ??
    (await prisma.label.create({
      data: { value, projectId: FEEDBACK_PROJECT_ID },
      select: { id: true },
    }))
  ).id;
}

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const parsed = feedbackSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0].message },
      { status: 400 }
    );
  }
  const body = parsed.data;
  const { notify, text, kind } = body;
  const isHtml = text.startsWith("<");
  if (
    body?.screenshotUrl &&
    (!isOwnStorageUrl(body.screenshotUrl) ||
      !(await servesAnImage(body.screenshotUrl)))
  ) {
    return NextResponse.json(
      { success: false, error: "Invalid screenshot URL" },
      { status: 400 }
    );
  }
  const context = Object.fromEntries(
    contextFields.map((field) => [field, body?.[field]?.trim() || undefined])
  ) as FeedbackContext;

  try {
    const brainTag = await isFeatureEnabled(
      HTPR_8887_FEEDBACK_BRAIN_TAG_FLAG,
      session.userId
    );
    const [user, project, labelIds] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, displayName: true, email: true },
      }),
      prisma.project.findFirst({
        where: { id: FEEDBACK_PROJECT_ID, status: "Normal" },
        select: {
          uniqueIdentifier: true,
          ownerId: true,
          section: {
            where: {
              deleted: false,
              visibility: true,
              id: FEEDBACK_SECTION_ID,
            },
            take: 1,
            select: { id: true, section_title: true },
          },
        },
      }),
      Promise.all(
        [FEEDBACK_LABEL_VALUE, ...(brainTag ? [BRAIN_LABEL_VALUE] : [])].map(
          labelIdFor
        )
      ),
    ]);

    const section = project?.section[0];
    if (!user || !project?.uniqueIdentifier || !section) {
      throw new Error("Feedback destination is not configured");
    }

    const titleSource = isHtml
      ? text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
      : text;
    const { task } = await createProvisionedTaskCore({
      creationChannel: "web",
      title: `${kind}: ${titleSource.split(/\r\n?|\n/, 1)[0].trim()}`.slice(
        0,
        MAX_TITLE_LENGTH
      ),
      description: `${feedbackDescription(text, isHtml, user, context)}${
        notify ? "<p><strong>Notify:</strong> yes</p>" : ""
      }`,
      userId: user.id,
      projectId: FEEDBACK_PROJECT_ID,
      sectionId: section.id,
      sectionTitle: section.section_title,
      projectIdentifier: project.uniqueIdentifier,
      createDrafts: false,
      labelIds,
      priorityIndex: FEEDBACK_PRIORITY_INDEX,
    });

    const members = await prisma.member.findMany({
      where: {
        projectId: FEEDBACK_PROJECT_ID,
        agentId: null,
        status: "Accepted",
      },
      select: { userId: true },
    });
    const recipientIds = [
      ...new Set([project.ownerId, ...members.map((member) => member.userId)]),
    ];
    const deliveries = await Promise.allSettled(
      recipientIds.map(async (recipientId) => {
        const result = await assigneesAssign(
          user as IUser,
          userIdSchema.parse(recipientId),
          task.id,
          undefined,
          undefined,
          { intent: "assign" }
        );
        if (result.status !== 200) {
          throw new Error(`assign failed with status ${result.status}`);
        }
        if (recipientId === user.id) {
          const assign = (result.json as any).body?.find(
            (a: any) => a.userId === user.id && !a.agentId
          );
          await prisma.notification.create({
            data: {
              assignId: assign?.id,
              userId: user.id,
              taskId: task.id,
              projectId: FEEDBACK_PROJECT_ID,
              type: "TaskMovedToInbox",
              fromUserId: user.id,
            },
          });
          void broadcastInboxChange(user.id, { originUserId: user.id });
        }
      })
    );
    deliveries.forEach((delivery, index) => {
      if (delivery.status === "rejected") {
        console.error(
          `Feedback inbox delivery failed for user ${recipientIds[index]}`,
          delivery.reason
        );
      }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to create feedback task", error);
    return NextResponse.json(
      { success: false, error: "Unable to send feedback" },
      { status: 500 }
    );
  }
}
