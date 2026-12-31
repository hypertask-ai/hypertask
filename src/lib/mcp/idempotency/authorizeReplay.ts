import { RefusalError } from '@/lib/api/refusal'
import { crossTeamProjectFence } from "@/lib/agents/crossTeam";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere, savedViewBoardAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { BoardKnowledgePrincipal } from "@/lib/rag/retrieveBoardKnowledge";
import type { AgentId, UserId } from "@/lib/ids";

export class IdempotencyAccessError extends RefusalError {
  readonly status = 404;
  constructor() {
    super({ status: 404, reason: "not_found", message: "Resource not found or access denied" });
  }
}

async function requireEvery<Id>(ids: Set<Id>, findAuthorized: (ids: Id[]) => Promise<Id[]>) {
  if (!ids.size) return;
  const authorized = new Set(await findAuthorized([...ids]));
  for (const id of ids) if (!authorized.has(id)) throw new IdempotencyAccessError();
}

async function keepFound<Id>(ids: Id[], find: (id: Id) => Promise<unknown>) {
  const found = await Promise.all(ids.map(find));
  return ids.filter((_, index) => found[index]);
}

export async function authorizeIdempotencyReplay(result: object, principal: BoardKnowledgePrincipal) {
  try {
    const fence = principal.agentId && principal.teamScope == null
      ? await crossTeamProjectFence(principal.agentId as AgentId, principal.userId as UserId) : null;
    if (principal.teamScope == null && !fence) return;
    const project = { AND: [projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope), ...(fence ? [fence] : [])] };
    let resources = 0;
    const taskProjects = new Map<number, Set<number>>();
    const projectIds = new Set<number>();
    const reportIds = new Set<number>();
    const commentIds = new Set<number>();
    const pageIds = new Set<number>();
    const pagePublicIds = new Set<string>();
    const viewIds = new Set<string>();
    const activityIds = new Set<string>();
    const agentId = principal.agentId;
    function addTask(id: unknown, projectId?: unknown) {
      if (!Number.isSafeInteger(id)) throw new IdempotencyAccessError();
      const projects = taskProjects.get(Number(id)) ?? new Set<number>();
      if (projectId != null) projects.add(Number(projectId));
      taskProjects.set(Number(id), projects);
    }
    function visit(value: unknown, kind?: string): void {
      if (value == null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item, kind);
        return;
      }
      const row = value as Record<string, unknown>;
      if (["task", "tasks", "parentTask", "parent_task", "subTasks", "sub_tasks", "relatedTasks", "related_tasks"].includes(kind ?? "") && row.id != null) {
        resources++;
        addTask(row.id, row.projectId);
      } else if (kind === "page") {
        resources++;
        if (row.publicId) pagePublicIds.add(String(row.publicId));
        else pageIds.add(Number(row.id));
      } else if (kind === "report") {
        resources++;
        reportIds.add(Number(row.id));
      } else if (kind === "comment") {
        resources++;
        commentIds.add(Number(row.id));
      } else if (kind === "board") {
        resources++;
        projectIds.add(Number(row.id));
      } else if (kind === "view") {
        resources++;
        viewIds.add(String(row.id));
      } else if (kind === "activity") {
        resources++;
        if (!agentId) throw new IdempotencyAccessError();
        activityIds.add(String(row.id));
      }
      for (const [key, child] of Object.entries(row)) {
        if (["parentTaskId", "parent_task_id", "parent_id", "taskId", "task_id"].includes(key) && child != null) {
          resources++;
          addTask(child);
        }
        if (["projectId", "project_id"].includes(key) && child != null) {
          resources++;
          if (!Number.isSafeInteger(child)) throw new IdempotencyAccessError();
          projectIds.add(Number(child));
        }
        visit(child, key);
      }
    }
    visit(result);
    const boardless = "projectId" in result && result.projectId === null;
    if (!resources && !boardless) throw new IdempotencyAccessError();
    const pageAccess = { project, OR: [{ taskId: null }, { task: { project } }] };
    await Promise.all([
      requireEvery(new Set(taskProjects.keys()), async (ids) => {
        if (ids.length > 1 && typeof prisma.task.findMany === "function") {
          const rows = await prisma.task.findMany({ where: { id: { in: ids }, project }, select: { id: true, projectId: true } });
          return rows.filter((row) => [...(taskProjects.get(row.id) ?? [])].every((projectId) => projectId === row.projectId)).map((row) => row.id);
        }
        return keepFound(ids, async (id) => {
          const projects = [...(taskProjects.get(id) ?? [])];
          const wheres = projects.length ? projects.map((projectId) => ({ id, project, projectId })) : [{ id, project }];
          const found = await Promise.all(wheres.map((where) => prisma.task.findFirst({ where, select: { id: true } })));
          return found.every(Boolean);
        });
      }),
      requireEvery(projectIds, async (ids) => ids.length > 1 && typeof prisma.project.findMany === "function"
        ? (await prisma.project.findMany({ where: { id: { in: ids }, ...project }, select: { id: true } })).map((row) => row.id)
        : keepFound(ids, (id) => prisma.project.findFirst({ where: { id, ...project }, select: { id: true } }))),
      requireEvery(reportIds, async (ids) => ids.length > 1 && typeof prisma.report.findMany === "function"
        ? (await prisma.report.findMany({ where: { id: { in: ids }, project }, select: { id: true } })).map((row) => row.id)
        : keepFound(ids, (id) => prisma.report.findFirst({ where: { id, project }, select: { id: true } }))),
      requireEvery(commentIds, async (ids) => ids.length > 1 && typeof prisma.comment.findMany === "function"
        ? (await prisma.comment.findMany({ where: { id: { in: ids }, task: { project } }, select: { id: true } })).map((row) => row.id)
        : keepFound(ids, (id) => prisma.comment.findFirst({ where: { id, task: { project } }, select: { id: true } }))),
      requireEvery(pageIds, async (ids) => ids.length > 1 && typeof prisma.page.findMany === "function"
        ? (await prisma.page.findMany({ where: { id: { in: ids }, ...pageAccess }, select: { id: true } })).map((row) => row.id)
        : keepFound(ids, (id) => prisma.page.findFirst({ where: { id, ...pageAccess }, select: { id: true } }))),
      requireEvery(pagePublicIds, async (ids) => ids.length > 1 && typeof prisma.page.findMany === "function"
        ? (await prisma.page.findMany({ where: { publicId: { in: ids }, ...pageAccess }, select: { publicId: true } })).map((row) => row.publicId)
        : keepFound(ids, (publicId) => prisma.page.findFirst({ where: { publicId, ...pageAccess }, select: { id: true } }))),
      requireEvery(viewIds, async (ids) => {
        const project_view = { project: savedViewBoardAccessWhere(principal.userId, principal.agentId, principal.teamScope) };
        return ids.length > 1 && typeof prisma.view.findMany === "function"
          ? (await prisma.view.findMany({ where: { id: { in: ids }, project_view }, select: { id: true } })).map((row) => row.id)
          : keepFound(ids, (id) => prisma.view.findFirst({ where: { id, project_view }, select: { id: true } }));
      }),
      requireEvery(activityIds, async (ids) => {
        if (!agentId) throw new IdempotencyAccessError();
        const run = { agentId, task: { project } };
        return ids.length > 1 && typeof prisma.agentRunActivity.findMany === "function"
          ? (await prisma.agentRunActivity.findMany({ where: { id: { in: ids }, run }, select: { id: true } })).map((row) => row.id)
          : keepFound(ids, (id) => prisma.agentRunActivity.findFirst({ where: { id, run }, select: { id: true } }));
      }),
    ]);
  } catch (error) {
    if (!(error instanceof IdempotencyAccessError)) {
      console.warn("[idempotency] replay authorization failed", { errorName: error instanceof Error ? error.name : "unknown" });
    }
    throw error;
  }
}
