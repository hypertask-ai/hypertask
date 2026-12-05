import { agentIdSchema, userIdSchema } from "@/lib/identity";
import prisma from "@/lib/prisma";
import { generalConfig } from "@/lib/configs/general.config";
import { broadcastBoardChange, broadcastTaskChange } from "@/lib/realtime/server";
import assigneesAssign from "@/utils/controllers/assignees/assign";
import type { IUser } from "@/models/model";

export type WebhookTask = {
  id: number;
  projectId: number;
  userId: number;
  sectionId: number | null;
  riskLevel: "Low" | "Medium" | "High" | null;
};

export const MERGED_PULL_REQUEST_SECTION = "QA" as const;
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function repositoryParts(fullName: unknown) {
  if (typeof fullName !== "string") return null;
  const [owner, repository, ...extra] = fullName.toLowerCase().split("/");
  return owner && repository && extra.length === 0 ? { owner, repository } : null;
}

async function githubWebhookActor(): Promise<IUser> {
  const botUser = await prisma.user.findUnique({
    where: { id: generalConfig.hyperAiId },
    select: {
      id: true,
      email: true,
      displayName: true,
      photoURL: true,
    },
  });
  if (!botUser) throw new Error("HyperAI user not found");

  return {
    id: botUser.id,
    email: botUser.email ?? "",
    displayName: botUser.displayName ?? undefined,
    photoURL: botUser.photoURL ?? undefined,
    uid: "",
    stripe_customer_id: "",
    joinedAt: new Date(),
    UserSettingId: "",
    UserSetting: {} as IUser["UserSetting"],
  };
}

export async function reconcileMergedPullRequestAssignees(
  task: WebhookTask,
): Promise<boolean> {
  let changed = false;
  try {
    const currentTask = await prisma.task.findUnique({
      where: { id: task.id },
      select: { projectId: true, sectionId: true, status: true },
    });
    if (
      !currentTask ||
      currentTask.status !== "Normal" ||
      currentTask.projectId !== task.projectId ||
      currentTask.sectionId === null
    ) {
      return false;
    }

    const qaSection = await prisma.section.findUnique({
      where: { id: currentTask.sectionId },
      select: {
        id: true,
        projectId: true,
        deleted: true,
        section_title: true,
        autoAssignAgentId: true,
      },
    });
    if (
      !qaSection ||
      qaSection.deleted ||
      qaSection.projectId !== task.projectId ||
      qaSection.section_title.toLowerCase() !==
        MERGED_PULL_REQUEST_SECTION.toLowerCase()
    ) {
      return false;
    }

    const qaAgentId = qaSection.autoAssignAgentId;
    if (!qaAgentId) {
      console.warn(
        `[GitHub webhook] QA section ${qaSection.section_title} has no agent auto-assignee; task ${task.id} assignments were not changed.`,
      );
      return false;
    }

    const actor = await githubWebhookActor();
    const mutationOptions = {
      expectedProjectId: task.projectId,
      expectedSectionId: qaSection.id,
      allowHumanOverride: false,
    };
    const qaAssignment = await assigneesAssign(
      actor,
      null,
      task.id,
      agentIdSchema.parse(qaAgentId),
      undefined,
      { ...mutationOptions, intent: "assign" },
    );
    if (qaAssignment.status !== 200) {
      console.warn(
        `[GitHub webhook] Task ${task.id} QA assignment cleanup was skipped (status ${qaAssignment.status}):`,
        "message" in qaAssignment.json ? qaAssignment.json.message : "Unknown assignment failure",
      );
      return false;
    }

    changed =
      "assignmentOutcome" in qaAssignment.json &&
      qaAssignment.json.assignmentOutcome === "created";
    const outgoingAgentAssignments = await prisma.assignees.findMany({
      where: { taskId: task.id, agentId: { not: null } },
      select: { userId: true, agentId: true },
    });
    for (const assignment of outgoingAgentAssignments) {
      if (!assignment.agentId || assignment.agentId === qaAgentId) continue;
      const removal = await assigneesAssign(
        actor,
        userIdSchema.parse(assignment.userId),
        task.id,
        agentIdSchema.parse(assignment.agentId),
        undefined,
        { ...mutationOptions, intent: "unassign" },
      );
      if (removal.status !== 200) {
        console.warn(
          `[GitHub webhook] Task ${task.id} outgoing agent ${assignment.agentId} cleanup was skipped (status ${removal.status}):`,
          "message" in removal.json
            ? removal.json.message
            : "Unknown unassignment failure",
        );
        return changed;
      }
      changed = true;
    }
    return changed;
  } catch (error) {
    console.warn(
      `[GitHub webhook] Task ${task.id} QA assignment cleanup was skipped (status exception):`,
      error instanceof Error ? error.message : String(error),
    );
    return changed;
  }
}

export async function broadcastPullRequestChanges(
  boardId: number,
  taskIds: Iterable<number>,
): Promise<void> {
  const results = await Promise.allSettled([
    broadcastBoardChange(boardId, {
      originUserId: generalConfig.hyperAiId,
    }),
    ...[...taskIds].map((taskId) =>
      broadcastTaskChange(taskId, {
        originUserId: generalConfig.hyperAiId,
      }),
    ),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.warn("[GitHub webhook] Realtime delivery failed", result.reason);
    }
  }
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
