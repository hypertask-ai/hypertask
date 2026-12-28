import { Prisma, type Status, type Task } from "@prisma/client";
import type { ProjectId } from "@/lib/ids";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import type { TaskMovedActivityProps, createTaskMovedActivityInTransaction } from "../activities/createTaskMovedActivity";
import type { WebhookActor, WebhookDelivery, WebhookTaskChanges } from "@/lib/mcp/webhooks/events";

export type UpdateTaskSingleOptions = {
  saveDeadline?: number;
  onCommitted?: (result: UpdateTaskSingleResult) => void;
  teamScope?: AgentTokenTeamScope | null;
  allowProjectChange?: boolean;
  allowTrash?: boolean;
  onProjectChangedInTx?: (
    tx: Prisma.TransactionClient,
    before: Task,
    after: Task,
  ) => Promise<void>;
  skipAutoAssign?: boolean;
  skipRecurrence?: boolean;
  trustedCaller?: boolean;
  expectedDescription?: string;
  expectedTitle?: string;
  expectedProjectId?: number;
  expectedSectionId?: number;
  expectedUpdatedAt?: Date;
  expectedAssigneeAgentId?: string;
  expectedStatus?: Status;
  taskMovedActivity?: Pick<
    TaskMovedActivityProps,
    "fromAgent" | "sendNotification"
  >;
};

const DONE_COLUMN_NAME =
  /^(?:done|complete|completed|shipped|closed|finished|live|released)$/i;
const OBSERVATION_OPEN_WORD =
  /\b(?:unfinished|still open|not finished|not done|incomplete|remains open)\b/gi;
const OBSERVATION_NEGATED_OPEN = /(?:\bno longer|\bnot|\bnever)\s+$/i;
const OBSERVATION_GATE_LABEL =
  /^(?:[-*•]\s*)?(?:the\s+|this\s+|our\s+)?(?:full[- ]day\s+)?observation(?:\s+gate)?\b/i;
const CHECKLIST_ITEM = /<li\b([^>]*)>([\s\S]*?)(?=<\/li>|<li\b|<\/ul>|$)/gi;

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function uncheckedObservationItem(html: string): string | null {
  for (const item of html.matchAll(CHECKLIST_ITEM)) {
    const checked = /data-checked\s*=\s*["']?([a-z]+)/i.exec(item[1]);
    if (!checked || checked[1].toLowerCase() === "true") continue;
    const label = plainText(item[2]);
    if (/\bobservation\b/i.test(label)) return label;
  }
  return null;
}

function gateLines(html: string): string[] {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/\s*(?:p|div|li|h[1-6]|tr|section|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .split("\n");
}

function openObservationLine(html: string): string | null {
  for (const line of gateLines(html)) {
    const text = line
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    const label = OBSERVATION_GATE_LABEL.exec(text);
    if (!label) continue;
    const statusClause = text.slice(label[0].length).split(/[.;,]/)[0];
    for (const word of statusClause.matchAll(new RegExp(OBSERVATION_OPEN_WORD.source, "gi"))) {
      if (!OBSERVATION_NEGATED_OPEN.test(text.slice(0, label[0].length + (word.index ?? 0)))) {
        return text;
      }
    }
  }
  return null;
}

export function openObservationGates(...sources: Array<string | null | undefined>): string[] {
  const gates: string[] = [];
  for (const source of sources) {
    if (!source) continue;
    for (const gate of [uncheckedObservationItem(source), openObservationLine(source)]) {
      if (gate && !gates.includes(gate)) gates.push(gate);
    }
  }
  return gates;
}

export function openObservationGateMessage(gates: string[]): string {
  return `Cannot mark this ticket done. The full-day observation gate is still unfinished: ${gates
    .map((gate) => `"${gate}"`)
    .join("; ")}.`;
}

export function destinationIsDoneColumn(section: {
  section_title: string;
  isDone: boolean | null;
}): boolean {
  return section.isDone ?? DONE_COLUMN_NAME.test(section.section_title.trim());
}

export const TASK_IDENTITY_CONFLICT_CODE = "TASK_IDENTITY_CONFLICT";

export function isTaskIdentityConflict(error: unknown): boolean {
  const target =
    error instanceof Prisma.PrismaClientKnownRequestError
      ? error.meta?.target
      : undefined;
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002" &&
    Array.isArray(target) &&
    target.includes("projectId") &&
    target.includes("uniqueIndex")
  );
}

export type UpdateTaskSingleResult = {
  status: number;
  json: any;
  oldTask?: any;
  commentActivity?: any;
  moveActivity?: Awaited<
    ReturnType<typeof createTaskMovedActivityInTransaction>
  > | null;
};

export function taskUpdatedEvent(updatedTask: Pick<Task, "id" | "ticketNumber" | "projectId" | "title">, changes: Record<string, unknown>, userId: number, agentId?: string | null): WebhookDelivery {
  return {
    event: "task.updated",
    data: {
      task: {
        id: updatedTask.id,
        ticketNumber: updatedTask.ticketNumber,
        projectId: updatedTask.projectId as ProjectId,
        title: updatedTask.title,
      },
      changes: changes as unknown as WebhookTaskChanges,
      actor: { userId, agentId: agentId ?? null } as WebhookActor,
    },
  };
}
