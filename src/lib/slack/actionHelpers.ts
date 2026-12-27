import type { UserId } from "@/lib/ids";
import type { Status } from "@prisma/client";
import { PriorityConstants } from "@/lib/constants/constants";
import { mapTaskToMcpGetResponse } from "@/lib/mcp/tasks/mappers";
import type { SlackBlock, SlackTaskView } from "@/lib/slack/blocks";
import type { SlackActor } from "@/lib/slack/userLink";
import type { IUser } from "@/models/model";
import { markdownToHtml } from "@/utils/helperFunctions/markdownToHtml";
import { sanitizeRichHtml } from "@/utils/helperFunctions/sanitizeRichHtml";

export function mapSlackTask(task: any, userId: UserId | number): SlackTaskView {
  const mapped = mapTaskToMcpGetResponse(task, userId);
  return {
    boardTitle: mapped.boardTitle,
    commentCount: mapped.totalComments,
    dueDate: mapped.dueDate,
    priority: mapped.priority,
    projectId: mapped.projectId,
    section: mapped.section,
    status: mapped.status,
    ticketNumber: mapped.ticketNumber,
    title: mapped.title,
    uniqueIndex: mapped.uniqueIndex,
  };
}

export function toActivityUser(actor: SlackActor): IUser {
  return {
    ...actor.user,
    uid: "",
    joinedAt: new Date(),
    stripe_customer_id: "",
    UserSettingId: "",
    UserSetting: {} as IUser["UserSetting"],
    photoURL: actor.user.photoURL ?? undefined,
    displayName: actor.user.displayName ?? undefined,
  } as IUser;
}

export function toStoredHtml(value: string): string {
  return sanitizeRichHtml(markdownToHtml(value));
}

export function requiredString(value: unknown, label: string): string {
  const result = optionalString(value);
  if (!result) throw new Error(`${label} is required.`);
  return result;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function optionalStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : [];
}

export function optionalNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function requiredPositiveInt(value: unknown, label: string): number {
  const number = optionalNumber(value);
  if (!number || !Number.isInteger(number) || number <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return number;
}

export function clampLimit(value: unknown, fallback: number): number {
  const number = optionalNumber(value);
  return Math.min(Math.max(Math.floor(number ?? fallback), 1), 20);
}

export function priorityToIndex(value?: string): number {
  if (!value) return 0;
  const normalized = value.trim().toLowerCase();
  const match = PriorityConstants.find(
    (priority) => priority.Priority_Value.toLowerCase() === normalized,
  );
  if (!match) throw new Error("Priority must be low, medium, high, urgent, or no priority.");
  return match.priority_index;
}

export function priorityTitle(value: string): string {
  const index = priorityToIndex(value);
  return PriorityConstants.find((priority) => priority.priority_index === index)!.Priority_Value;
}

export function normalizeStatus(value?: string): Status | undefined {
  if (!value) return undefined;
  const normalized = value.toLowerCase();
  if (normalized === "normal") return "Normal";
  if (normalized === "archive" || normalized === "archived") return "Archive";
  if (normalized === "deleted") return "Deleted";
  throw new Error("Status must be Normal, Archive, or Deleted.");
}

export function normalizeWritableStatus(value?: string): Status | undefined {
  const status = normalizeStatus(value);
  if (status === "Deleted") {
    throw new Error("Slack can only set task status to Normal or Archive.");
  }
  return status;
}

export function parseOptionalDate(value: unknown): Date | undefined {
  const raw = optionalString(value);
  if (!raw) return undefined;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid due date: "${raw}".`);
  return date;
}

export function parseNullableDate(value: unknown): Date | null {
  if (value === null || value === "") return null;
  const raw = requiredString(value, "Due date");
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid due date: "${raw}".`);
  return date;
}

export function headerBlock(text: string): SlackBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
}
