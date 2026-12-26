import type { TAgentBoardAccess } from "@/lib/agents/boardAccess";
import type { TAgentWorkingOn } from "@/lib/agents/working";
import type {
  AgentRuntimeHealth,
  AgentRuntimeQueueItem,
  AgentRuntimeSnapshot,
} from "@/lib/agents/runtimeState";
import type { AgentScopes } from "@/lib/mcp/agents/scopes";
import type { ProjectId, UserId } from "@/lib/ids";
import type { Project, User } from "@prisma/client";

type InferredTask = {
  ticketNumber: string | null;
  uniqueIndex: number;
  title: string;
  section: string;
  projectId: ProjectId | Project["id"];
  dueDate: Date | null;
  project: { name: string; title: string | null };
  priority: { Priority_Value: string; priority_index: number } | null;
};

export function buildInferredAgentQueue({
  runtimeIsCurrent,
  inferredTasks,
  working,
}: {
  runtimeIsCurrent: boolean;
  inferredTasks: InferredTask[];
  working: TAgentWorkingOn | null | undefined;
}): AgentRuntimeQueueItem[] {
  if (runtimeIsCurrent) return [];
  return inferredTasks.map((task) => ({
    ticket: task.ticketNumber ?? `Task ${task.uniqueIndex}`,
    title: task.title,
    url: `/detail/project-${task.projectId}/${task.uniqueIndex}`,
    boardId: task.projectId,
    boardName: task.project.title ?? task.project.name,
    section: task.section,
    state: working?.ticket === task.ticketNumber ? "running" : "pending",
    reason: "assignment",
    priority: task.priority?.Priority_Value ?? null,
    dueAt: task.dueDate?.toISOString() ?? null,
    startedAt: working?.ticket === task.ticketNumber ? working.since : null,
  }));
}

type AgentDetailsFields = {
  id: string;
  displayName: string;
  visibility: string;
  photoURL: string | null;
  createdAt: Date;
  revokedAt: Date | null;
  archivedAt: Date | null;
  userId: UserId | User["id"];
  runtimeType: string;
  prompt: string | null;
  modelOptionId: string | null;
  heartbeatAt: Date | null;
  runtimeGeneration: number;
};

type AgentBoardMembership = {
  project: {
    id: number;
    name: string;
    title: string | null;
    team: { id: string; title: string | null } | null;
  };
};

type AgentOperationQueue = {
  source: "runtime" | "inferred";
  queue: AgentRuntimeQueueItem[];
};

type AgentOperationsCounts = {
  sourceTotal: number | null;
  eligiblePool: number | null;
  assigned: number;
  unowned: number;
  specialistOwned: number;
  processedUnowned: number;
};

export function buildAgentDetailsPayload({
  agentFields,
  slug,
  lastPostedAt,
  working,
  mcpTokenJti,
  members,
  boardAccess,
  permissions,
  createdAt,
  revokedAt,
  archivedAt,
  heartbeatAt,
  operations,
  runtimeHealth,
  runtimeSnapshot,
  sourceBreakdown,
  counts,
  inferredQueue,
}: {
  agentFields: AgentDetailsFields;
  slug: string;
  lastPostedAt: Date | null;
  working: TAgentWorkingOn | null | undefined;
  mcpTokenJti: string | null;
  members: AgentBoardMembership[];
  boardAccess: TAgentBoardAccess[];
  permissions: unknown;
  createdAt: Date;
  revokedAt: Date | null;
  archivedAt: Date | null;
  heartbeatAt: Date | null;
  operations: AgentOperationQueue;
  runtimeHealth: AgentRuntimeHealth;
  runtimeSnapshot: AgentRuntimeSnapshot | null;
  sourceBreakdown: Array<{ boardId: number; section: string; eligible: number }>;
  counts: AgentOperationsCounts;
  inferredQueue: AgentRuntimeQueueItem[];
}) {
  return {
    ...agentFields,
    slug,
    lastPostedAt: lastPostedAt?.toISOString() ?? null,
    working: working ?? null,
    hasMcpToken: Boolean(mcpTokenJti),
    boards: members.map(({ project }) => ({
      id: project.id,
      name: project.title ?? project.name,
      teamId: project.team?.id ?? null,
      teamName: project.team?.title ?? null,
    })),
    boardAccess,
    postsToImportant:
      (permissions as AgentScopes | null)?.postsToImportant !== false,
    createdAt: createdAt.toISOString(),
    revokedAt: revokedAt ? revokedAt.toISOString() : null,
    archivedAt: archivedAt ? archivedAt.toISOString() : null,
    heartbeatAt: heartbeatAt ? heartbeatAt.toISOString() : null,
    operations: {
      source: operations.source,
      health: runtimeHealth,
      snapshot: runtimeSnapshot,
      queue: operations.queue,
      sourceBreakdown,
      counts: {
        sourceTotal: counts.sourceTotal,
        eligiblePool: counts.eligiblePool,
        workerQueue:
          operations.source === "runtime"
            ? operations.queue.length
            : inferredQueue.length,
        assigned: counts.assigned,
        unowned: counts.unowned,
        specialistOwned: counts.specialistOwned,
        processedUnowned: counts.processedUnowned,
        directMentions:
          operations.source === "runtime"
            ? operations.queue.filter((item) => item.reason === "direct_mention")
                .length
            : 0,
      },
    },
  };
}
