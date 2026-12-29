import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { inlineAgentImagesForUser } from "@/lib/media/inlineAgentImages.server";
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import type { IUser } from "@/models/model";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { updateTaskSingle } from "@/utils/controllers/tasks/single";
import { broadcastBoardChange, broadcastTaskChange } from "@/lib/realtime/server";
import { recordHumanBoardActivity } from "@/lib/ai/humanBoardActivity";
import { extractTaskReferencesFromCommentText } from "@/utils/controllers/comments/extractTaskReferences";
import { addRelatedTasks } from "@/utils/controllers/tasks/addRelatedTasks";
import { taskWriteRoute } from "./route";
import { resolveActingAgent } from "@/lib/auth/resolveActingAgent";
import { isTaskSaveTimeout, taskSaveBudget, TASK_SAVE_LIMIT_MS, TASK_SAVE_TOO_LONG } from "@/lib/tasks/saveLimit";

const schema = z.custom<{ newTask: Record<string, any>; agentId?: unknown; saveDeadline?: unknown; expectedUpdatedAt?: unknown; expectedDescription?: unknown; expectedTitle?: unknown }>(
  (body) => !!(body as { newTask?: { id?: unknown } } | null)?.newTask?.id,
);

function taskIdentityFromJson(json: unknown): { projectId?: ProjectId | number; id?: number } {
  if (typeof json !== "object" || json === null) return {};
  const body = json as { projectId?: unknown; id?: unknown };
  return {
    projectId: typeof body.projectId === "number" ? body.projectId : undefined,
    id: typeof body.id === "number" ? body.id : undefined,
  };
}

async function userCanAccessProject(userId: UserId | number, projectId: ProjectId | number, agentId: AgentId | string | null, teamScope?: AgentTokenTeamScope | null) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...taskWriteAccessWhere(userId, agentId, teamScope) },
    select: { id: true },
  });
  if (project) recordAgentBoardScopeMiss(project.id, "write");
  return !!project;
}

export const PUT = taskWriteRoute({
  schema,
  validationMessage: "Task id is required",
  validateBeforeAuth: true,
  operation: async ({ newTask, agentId, saveDeadline, expectedUpdatedAt, expectedDescription, expectedTitle }, session) => {
    const callerDeadline = typeof saveDeadline === "number" && Number.isFinite(saveDeadline) ? saveDeadline : Infinity;
    const budget = taskSaveBudget(Math.min(Date.now() + TASK_SAVE_LIMIT_MS, callerDeadline));
    let committedResponse: ReturnType<typeof NextResponse.json> | undefined;
    try {
      return await budget.run(async () => {
      let parsedExpectedUpdatedAt: Date | undefined;
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null) {
        if (typeof expectedUpdatedAt !== "string" && typeof expectedUpdatedAt !== "number") {
          return NextResponse.json({ message: "Invalid expectedUpdatedAt" }, { status: 400 });
        }
        const parsed = new Date(expectedUpdatedAt);
        if (Number.isNaN(parsed.getTime())) {
          return NextResponse.json({ message: "Invalid expectedUpdatedAt" }, { status: 400 });
        }
        parsedExpectedUpdatedAt = parsed;
      }
      if (expectedDescription !== undefined && typeof expectedDescription !== "string") {
        return NextResponse.json({ message: "Invalid expectedDescription" }, { status: 400 });
      }
      if (expectedTitle !== undefined && typeof expectedTitle !== "string") {
        return NextResponse.json({ message: "Invalid expectedTitle" }, { status: 400 });
      }
      const actingAgent = resolveActingAgent({ sessionAgentId: session.agentId as AgentId | undefined, bodyAgentId: agentId });
      if (!actingAgent.ok) {
        return NextResponse.json({ message: actingAgent.message }, { status: actingAgent.status });
      }
      const actingAgentId = actingAgent.agentId;
      const [taskToUpdate, sessionUser, ownedAgent] = await Promise.all([
        prisma.task.findUnique({ where: { id: newTask.id }, select: { projectId: true } }),
        prisma.user.findUnique({
          where: { id: session.userId },
          select: { displayName: true, photoURL: true, email: true },
        }),
        actingAgentId ? prisma.agent.findFirst({
          where: { id: actingAgentId, userId: session.userId, revokedAt: null },
          select: { id: true },
        }) : Promise.resolve(null),
      ]);
      if (actingAgentId && !ownedAgent) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }
      if (taskToUpdate && !(await userCanAccessProject(session.userId, taskToUpdate.projectId, actingAgentId, session.teamScope))) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }
      if (taskToUpdate && newTask.projectId != null && newTask.projectId !== taskToUpdate.projectId &&
          !(await userCanAccessProject(session.userId, newTask.projectId, actingAgentId, session.teamScope))) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }
      const currentUser = {
        id: session.userId,
        displayName: sessionUser?.displayName ?? "",
        photoURL: sessionUser?.photoURL ?? undefined,
        email: sessionUser?.email ?? undefined,
      } as unknown as IUser;
      if (actingAgentId && typeof newTask.description === "string") {
        newTask.description = await inlineAgentImagesForUser(newTask.description, session.userId, { inlineImages: newTask.inline_images });
      }
      delete newTask.inline_images;
      budget.remaining();
      const response = await updateTaskSingle(newTask, currentUser, actingAgentId, {
        teamScope: session.teamScope,
        saveDeadline: budget.deadline,
        ...(parsedExpectedUpdatedAt ? { expectedUpdatedAt: parsedExpectedUpdatedAt } : {}),
        ...(typeof expectedDescription === "string" ? { expectedDescription } : {}),
        ...(typeof expectedTitle === "string" ? { expectedTitle } : {}),
        onCommitted: (saved) => {
          committedResponse = NextResponse.json(saved.json, { status: saved.status });
        },
      });
      if (response.status === 200) {
        const written = taskIdentityFromJson(response.json);
        committedResponse = NextResponse.json(response.json, { status: response.status });
        void broadcastBoardChange(written.projectId ?? newTask?.projectId, {
          originUserId: currentUser?.id as UserId | undefined,
        });
        void recordHumanBoardActivity(written.projectId ?? taskToUpdate?.projectId, {
          agentId: actingAgentId, source: session.source,
        });
        if (newTask?.description !== undefined || newTask?.title !== undefined || newTask?.status !== undefined) {
          try {
            await broadcastTaskChange(written.id ?? newTask?.id, {
              originUserId: currentUser?.id as UserId | undefined,
            });
          } catch (error) {
            console.warn("[tasks/single] task realtime broadcast failed", error);
          }
        }
        if (typeof newTask?.description === "string") {
          const relatedTaskId = written.id ?? newTask.id;
          void (async () => {
            try {
              const refs = extractTaskReferencesFromCommentText(newTask.description);
              if (refs.length === 0) return;
              await addRelatedTasks({ relatedTasks: refs, currentTaskId: relatedTaskId }, currentUser.id, actingAgentId, session.teamScope);
            } catch (error) {
              console.warn("[tasks/single] description relations failed:", error);
            }
          })();
        }
      }
      return committedResponse ?? NextResponse.json(response.json, { status: response.status });
      });
    } catch (error) {
      if (isPlanLimitReachedError(error)) {
        const refusal = planLimitResponse(error);
        return NextResponse.json(refusal.body, { status: refusal.status });
      }
      if (isTaskSaveTimeout(error)) {
        return committedResponse ?? NextResponse.json({ message: TASK_SAVE_TOO_LONG }, { status: 503 });
      }
      console.log(error);
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
});
