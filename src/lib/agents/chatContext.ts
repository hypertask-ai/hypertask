import type { Agent, Prisma, User } from "@prisma/client";
import { ok, parseProjectId, parseTaskId, userIdSchema, type ProjectId, type TaskId } from "@/lib/ids";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";

export function agentChatContextPayload(
  text: string,
  context: Prisma.JsonValue | undefined,
) {
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    return { text };
  }
  const label = context.scope === "ticket"
    ? `${context.ticket_number ?? context.task_id} ${JSON.stringify(context.title)} on board ${context.project_id}`
    : context.scope === "board"
      ? `board ${context.project_id} ${JSON.stringify(context.title)}`
      : "all boards";
  return { context, text: `Context: ${label}\n\n${text}` };
}

export type AgentChatContext = {
  project_id?: number;
  task_id?: number;
  scope?: "ticket";
  surface_path?: string;
};

export type QueuedAgentChatMessage = {
  id: string;
  content: string;
  context?: AgentChatContext;
};

type ContextReader = Pick<Prisma.TransactionClient, "project" | "task">;

export async function readableAgentChatContextIds(
  db: ContextReader,
  recipient: { userId: User["id"]; agentId: Agent["id"] | null; teamScope?: AgentTokenTeamScope | null },
  messages: Array<{ id: string; context?: Prisma.JsonValue | null }>,
): Promise<Set<string>> {
  const readable = new Set<string>();
  const targets = new Map<string, { projectId: ProjectId; taskId: TaskId | null }>();
  for (const message of messages) {
    const context = message.context;
    if (!context || typeof context !== "object" || Array.isArray(context)) {
      readable.add(message.id);
      continue;
    }
    const stored = context as Prisma.JsonObject;
    if (typeof stored.project_id !== "number") {
      readable.add(message.id);
      continue;
    }
    const projectId = parseProjectId(stored.project_id);
    const taskId = typeof stored.task_id === "number" ? parseTaskId(stored.task_id) : ok(null);
    if (!projectId.ok || !taskId.ok) continue;
    targets.set(message.id, { projectId: projectId.value, taskId: taskId.value });
  }
  if (targets.size === 0) return readable;
  const access = projectContentAccessWhere(userIdSchema.parse(recipient.userId), recipient.agentId, recipient.teamScope);
  const projectIds = [...new Set([...targets.values()].map((target) => target.projectId))];
  const readableProjects = new Set(
    (await db.project.findMany({ where: { id: { in: projectIds }, ...access }, select: { id: true } })).map((project) => project.id),
  );
  const taskIds = [...new Set([...targets.values()].flatMap((target) => target.taskId === null ? [] : [target.taskId]))];
  const readableTasks = new Set(
    taskIds.length === 0
      ? []
      : (await db.task.findMany({ where: { id: { in: taskIds }, project: access }, select: { id: true, projectId: true } })).map((task) => `${task.projectId}:${task.id}`),
  );
  for (const [id, target] of targets) {
    if (readableProjects.has(target.projectId) && (target.taskId === null || readableTasks.has(`${target.projectId}:${target.taskId}`))) {
      readable.add(id);
    }
  }
  return readable;
}
