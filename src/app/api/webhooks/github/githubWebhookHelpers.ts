import prisma from "@/lib/prisma";
import { columnRoleFor } from "@/lib/mcp/boards/columnRole";
import { generalConfig } from "@/lib/configs/general.config";
import generateRank from "@/utils/generateRank";
import sendNotificationForTask from "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove";
import { updateTaskSingle } from "@/utils/controllers/tasks/single";
import type { IUser } from "@/models/model";
import { chooseReviewSectionName } from "./github-webhook-helpers";

export interface GithubPullRequestPayload {
  action: string;
  repository: {
    id: number;
    full_name: string;
    private: boolean;
    fork: boolean;
  };
  pull_request: {
    user: { id: number };
    id: number;
    number: number;
    title: string;
    body: string | null;
    html_url: string;
    author_association: string;
    merged: boolean;
    state: string;
    updated_at: string;
    head: {
      ref: string;
      sha: string;
    };
    base: {
      repo: {
        id: number;
        full_name: string;
      };
    };
  };
}

export interface GithubCheckSuitePayload {
  action: string;
  repository: {
    id: number;
    full_name: string;
    private: boolean;
    fork: boolean;
  };
  check_suite: {
    app: { id: number; name: string };
    head_sha: string;
    status: string;
    conclusion: string | null;
    updated_at: string;
    pull_requests: Array<{
      number: number;
      base: { repo: { full_name: string } };
    }>;
  };
}

export type WebhookTask = {
  id: number;
  projectId: number;
  userId: number;
  sectionId: number | null;
  riskLevel: "Low" | "Medium" | "High" | null;
};

export const MERGED_PULL_REQUEST_SECTION = "QA" as const;
export type PullRequestTargetSection =
  | ReturnType<typeof chooseReviewSectionName>
  | typeof MERGED_PULL_REQUEST_SECTION
  | null;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function repositoryParts(fullName: unknown) {
  if (typeof fullName !== "string") return null;
  const [owner, repository, ...extra] = fullName.toLowerCase().split("/");
  return owner && repository && extra.length === 0
    ? { owner, repository }
    : null;
}

export async function isTaskInDoneColumn(task: WebhookTask): Promise<boolean> {
  if (task.sectionId === null) return false;
  let current: { section_title: string; isDone: boolean | null } | null;
  try {
    current = await prisma.section.findUnique({
      where: { id: task.sectionId },
      select: { section_title: true, isDone: true },
    });
  } catch (error) {
    console.warn(
      `[GitHub webhook] Could not read the section of task ${task.id}.`,
      error,
    );
    return false;
  }
  if (!current || columnRoleFor(current) !== "done") return false;
  console.log(
    `[GitHub webhook] Task ${task.id} is in Done; merged PR does not move it.`,
  );
  return true;
}

export async function moveTaskForPullRequest(
  task: WebhookTask,
  targetSectionName: PullRequestTargetSection,
): Promise<boolean> {
  if (!targetSectionName) return false;
  const section = await prisma.section.findFirst({
    where: {
      projectId: task.projectId,
      deleted: false,
      section_title: { equals: targetSectionName, mode: "insensitive" },
    },
  });
  if (!section) {
    console.warn(
      `[GitHub webhook] Board ${task.projectId} has no ${targetSectionName} section; task ${task.id} was not moved.`,
    );
    return false;
  }
  if (section.id === task.sectionId) return false;

  const [lastTask, botUser] = await Promise.all([
    prisma.task.findFirst({
      where: { sectionId: section.id, status: "Normal" },
      orderBy: { ranking: "desc" },
      select: { ranking: true },
    }),
    prisma.user.findUnique({
      where: { id: generalConfig.hyperAiId },
      select: {
        id: true,
        email: true,
        displayName: true,
        photoURL: true,
      },
    }),
  ]);
  if (!botUser) throw new Error("HyperAI user not found");

  const currentUser = {
    id: botUser.id,
    email: botUser.email ?? "",
    displayName: botUser.displayName ?? undefined,
    photoURL: botUser.photoURL ?? undefined,
    uid: "",
    stripe_customer_id: "",
    joinedAt: new Date(),
    UserSettingId: "",
    UserSetting: {} as any,
  };
  const moveResult = await updateTaskSingle(
    {
      id: task.id,
      sectionId: section.id,
      section: section.section_title,
      ranking: generateRank(lastTask?.ranking, undefined),
      updatedAt: new Date(),
    },
    currentUser,
    null,
    {
      trustedCaller: true,
      taskMovedActivity: {
        sendNotification: () =>
          sendNotificationForTask(
            generalConfig.hyperAiId,
            "TaskMoved",
            task.id,
            task.projectId,
            null,
          ),
      },
    },
  );
  if (moveResult.status === 409) {
    console.warn(
      `[GitHub webhook] Task ${task.id} has an active write; its automatic move to ${targetSectionName} was skipped.`,
    );
    return false;
  }
  if (moveResult.status !== 200) throw new Error("Task move failed");
  return true;
}
