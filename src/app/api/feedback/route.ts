import type { UserId } from "@/lib/ids";
import { userIdSchema } from "@/lib/identity";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { IUser } from "@/models/model";
import { broadcastInboxChange } from "@/lib/realtime/server";
import { escapeHtml } from "@/utils/htmlEscape";
import assigneesAssign from "@/utils/controllers/assignees/assign";
import { createProvisionedTaskCore } from "@/utils/controllers/tasks/createTaskCore";
import { HYPERTASKS_STORAGE_PUBLIC_BASE_URL } from "@/lib/storage/hypertasksS3";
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

  const body = await request.json().catch((error: unknown) => {
    console.warn("[feedback] Could not parse request body", error instanceof Error ? error.name : "unknown");
    return null;
  });
  const notify = body?.notify === undefined ? true : body.notify;
  if (typeof notify !== "boolean") {
    return NextResponse.json(
      { success: false, error: "Notify must be a boolean" },
      { status: 400 }
    );
  }
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  const isHtml = text.startsWith("<");
  const textIsEmpty = isHtml ? isEmptyFeedbackHtml(text) : !text;
  const maxLength = isHtml ? MAX_FEEDBACK_HTML_LENGTH : MAX_FEEDBACK_LENGTH;
  if (textIsEmpty || text.length > maxLength) {
    return NextResponse.json(
      {
        success: false,
        error: `Feedback must be between 1 and ${maxLength} characters`,
      },
      { status: 400 }
    );
  }
  const contextFields = [
    "pathname",
    "pageTitle",
    "userAgent",
    "appVersion",
    "screenshotUrl",
  ] as const;
  if (
    contextFields.some(
      (field) =>
        body?.[field] !== undefined &&
        (typeof body[field] !== "string" || body[field].length > MAX_CONTEXT_LENGTH)
    )
  ) {
    return NextResponse.json(
      { success: false, error: "Feedback context fields must be strings up to 300 characters" },
      { status: 400 }
    );
  }
  const kind = body?.kind ?? "Bug";
  if (
    typeof kind !== "string" ||
    !FEEDBACK_KINDS.some((feedbackKind) => feedbackKind === kind)
  ) {
    return NextResponse.json(
      { success: false, error: "Invalid feedback kind" },
      { status: 400 }
    );
  }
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
    const [user, project, labelIds, [membersRead]] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, displayName: true, email: true },
      }),
      prisma.project.findFirst({
        relationLoadStrategy: "join",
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
        [FEEDBACK_LABEL_VALUE, BRAIN_LABEL_VALUE].map(labelIdFor)
      ),
      Promise.allSettled([
        prisma.member.findMany({
          where: { projectId: FEEDBACK_PROJECT_ID, agentId: null, status: "Accepted" },
          select: { userId: true },
        }),
      ]),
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

    if (membersRead.status === "rejected") throw membersRead.reason;
    const recipientIds = [
      ...new Set([project.ownerId, ...membersRead.value.map((member) => member.userId)]),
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
          const assign = result.json.body?.find(
            (a) => a.userId === user.id && !a.agentId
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
            select: { id: true },
          });
          void broadcastInboxChange(user.id as UserId, { originUserId: user.id as UserId });
        }
      })
    );
    deliveries.forEach((delivery, index) => {
      if (delivery.status === "rejected") {
        console.error("Feedback inbox delivery failed", {
          userId: recipientIds[index],
          reason: delivery.reason,
        });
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
