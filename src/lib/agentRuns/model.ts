import type {
  AgentRun,
  AgentRunActivity,
  ChatMessage,
  AgentRunActivityType,
  AgentRunStatus,
  AgentRunTrigger,
} from "@prisma/client";
import type {
  AgentWebhookEventInput,
  AgentWebhookRun,
} from "@/lib/agentWebhooks/events";
import type { AgentId, ProjectId, TaskId, UserId } from "@/lib/ids";

export const AGENT_RUN_STALE_AFTER_MS = 5 * 60 * 1000;
export const AGENT_TASK_RUN_EXPIRE_AFTER_MS = 6 * 60 * 60 * 1000;
export const AGENT_CHAT_TIMEOUT_MESSAGE = "Agent did not answer, try again";
export const AGENT_CHAT_STOPPED_MESSAGE = "Run stopped";
export const AGENT_CHAT_PARKED_MESSAGE =
  "This agent is parked: no runtime is connected to its chat, so it cannot answer right now. Your message is saved here.";

export const AGENT_CHAT_SYSTEM_MESSAGES: readonly string[] = [
  AGENT_CHAT_TIMEOUT_MESSAGE,
  AGENT_CHAT_STOPPED_MESSAGE,
  AGENT_CHAT_PARKED_MESSAGE,
];

export function isAgentChatSystemMessage(
  message: Pick<ChatMessage, "role" | "content" | "isDelivered">,
): boolean {
  return message.role === "assistant" && !message.isDelivered &&
    AGENT_CHAT_SYSTEM_MESSAGES.includes(message.content);
}
export const NONTERMINAL_AGENT_RUN_STATUSES: AgentRunStatus[] = [
  "ACTIVE",
  "STALE",
];
export const AGENT_RUN_ACTIVITY_TYPES = [
  "thought",
  "action",
  "response",
  "error",
  "elicitation",
] as const;
export const AGENT_RUN_TITLE_MAX_LENGTH = 250;
export const AGENT_RUN_ACTIVITY_TEXT_MAX_LENGTH = 8_000;
export const AGENT_RUN_ACTIVITY_LINK_MAX_LENGTH = 2_048;
export const AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH = 256;
export const AGENT_RUN_ACTIVITY_OPTIONS_MAX_COUNT = 10;

export type AgentRunActivityOption = {
  value: string;
  label: string;
};

export type AgentRunActivityInput = {
  type: AgentRunActivityType;
  text: string;
  link: string | null;
  options: AgentRunActivityOption[] | null;
  replyToMessageId: string | null;
};

export type SerializedAgentRunActivity = {
  id: string;
  runId: string;
  type: (typeof AGENT_RUN_ACTIVITY_TYPES)[number];
  text: string;
  link: string | null;
  options: AgentRunActivityOption[] | null;
  selectedOption: AgentRunActivityOption | null;
  selectedAt: string | null;
  selectedBy: UserId | null;
  createdAt: string;
  agentName?: string;
};

export class AgentRunInputError extends Error {}
export class AgentRunActivityInputError extends Error {}
export class AgentRunNotActiveError extends Error {}
export class AgentRunActivityConflictError extends Error {}
export class AgentRunActivityInProgressError extends Error {}
export class AgentRunSelectionConflictError extends Error {}
export class AgentRunWriteRoleError extends Error {}

export type AgentRunContext =
  | { taskId: TaskId; chatSessionId: null }
  | { taskId: null; chatSessionId: string };

export function agentRunTriggerForEvent(
  event: AgentWebhookEventInput["event"],
): AgentRunTrigger | null {
  if (event === "comment.mention") return "MENTION";
  if (event === "task.assigned") return "ASSIGNED";
  if (event === "chat.message") return "CHAT";
  return null;
}

export function agentRunContextForEvent(
  input: AgentWebhookEventInput,
): AgentRunContext | null {
  if (input.event === "chat.message" && input.chat?.sessionId) {
    return { taskId: null, chatSessionId: input.chat.sessionId };
  }
  if (
    (input.event === "comment.mention" || input.event === "task.assigned") &&
    input.taskId !== null
  ) {
    return { taskId: input.taskId, chatSessionId: null };
  }
  return null;
}

export function agentRunPromptForEvent(
  input: AgentWebhookEventInput,
): string | null {
  if (input.event === "comment.mention") return input.commentHtml ?? null;
  if (input.event === "chat.message") return input.chat?.text ?? null;
  return null;
}

export function serializeAgentRun(
  run: Pick<
    AgentRun,
    | "id"
    | "agentId"
    | "taskId"
    | "chatSessionId"
    | "trigger"
    | "status"
    | "createdAt"
    | "lastActivityAt"
    | "stoppedById"
  > & { title?: string | null },
): AgentWebhookRun {
  return {
    id: run.id,
    agentId: run.agentId as AgentId,
    taskId: run.taskId as TaskId | null,
    chatSessionId: run.chatSessionId,
    trigger: run.trigger.toLowerCase() as AgentWebhookRun["trigger"],
    ...(run.title ? { title: run.title } : {}),
    status: run.status.toLowerCase() as AgentWebhookRun["status"],
    createdAt: run.createdAt.toISOString(),
    lastActivityAt: run.lastActivityAt.toISOString(),
    stoppedBy: run.stoppedById,
  };
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export type RuntimeAgentRunInput = {
  taskId: TaskId;
  projectId?: ProjectId;
  boardNumber?: number;
  title: string | null;
  source: "runtime";
};

export function parseRuntimeAgentRunInput(value: unknown): RuntimeAgentRunInput {
  const body = objectRecord(value);
  if (!body) throw new AgentRunInputError("request body must be an object");
  const allowedFields = new Set(["taskId", "projectId", "boardNumber", "title", "source"]);
  const unknownField = Object.keys(body).find((key) => !allowedFields.has(key));
  if (unknownField) throw new AgentRunInputError(`unknown field: ${unknownField}`);
  if (!Number.isSafeInteger(body.taskId) || Number(body.taskId) < 1) {
    throw new AgentRunInputError("taskId must be a positive integer");
  }
  const projectId = optionalPositiveInteger(body.projectId, "projectId") as ProjectId | undefined;
  const boardNumber = optionalPositiveInteger(body.boardNumber, "boardNumber");
  if (body.source !== "runtime") {
    throw new AgentRunInputError('source must be "runtime"');
  }

  let title: string | null = null;
  if (body.title !== undefined && body.title !== null) {
    title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > AGENT_RUN_TITLE_MAX_LENGTH) {
      throw new AgentRunInputError(
        `title must be 1 to ${AGENT_RUN_TITLE_MAX_LENGTH} characters`,
      );
    }
  }
  return {
    taskId: Number(body.taskId) as TaskId,
    title,
    source: "runtime",
    ...(projectId === undefined ? {} : { projectId }),
    ...(boardNumber === undefined ? {} : { boardNumber }),
  };
}

function optionalPositiveInteger(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || Number(value) < 1) {
    throw new AgentRunInputError(`${field} must be a positive integer`);
  }
  return Number(value);
}

export function parseAgentRunStopInput(value: unknown): "DONE" | "STOPPED" {
  if (value === null || value === undefined) return "STOPPED";
  const body = objectRecord(value);
  if (!body) throw new AgentRunInputError("request body must be an object");
  const unknownField = Object.keys(body).find((key) => key !== "status");
  if (unknownField) throw new AgentRunInputError(`unknown field: ${unknownField}`);
  if (body.status === undefined) return "STOPPED";
  if (body.status === "done") return "DONE";
  if (body.status === "stopped") return "STOPPED";
  throw new AgentRunInputError('status must be "done" or "stopped"');
}

function parseActivityOptions(value: unknown): AgentRunActivityOption[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > AGENT_RUN_ACTIVITY_OPTIONS_MAX_COUNT
  ) {
    throw new AgentRunActivityInputError(
      `options must contain 1 to ${AGENT_RUN_ACTIVITY_OPTIONS_MAX_COUNT} choices`,
    );
  }

  const seen = new Set<string>();
  return value.map((rawOption) => {
    const option = objectRecord(rawOption);
    if (!option || Object.keys(option).some((key) => key !== "value" && key !== "label")) {
      throw new AgentRunActivityInputError(
        "each option must contain only value and label",
      );
    }
    const optionValue =
      typeof option.value === "string" ? option.value.trim() : "";
    const label = typeof option.label === "string" ? option.label.trim() : "";
    if (
      !optionValue ||
      !label ||
      optionValue.length > AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH ||
      label.length > AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH
    ) {
      throw new AgentRunActivityInputError(
        `option value and label must be 1 to ${AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH} characters`,
      );
    }
    if (seen.has(optionValue)) {
      throw new AgentRunActivityInputError("option values must be unique");
    }
    seen.add(optionValue);
    return { value: optionValue, label };
  });
}

export function parseAgentRunActivityInput(value: unknown): AgentRunActivityInput {
  const body = objectRecord(value);
  if (!body) throw new AgentRunActivityInputError("request body must be an object");
  const allowedFields = new Set(["type", "text", "link", "options", "replyToMessageId"]);
  const unknownField = Object.keys(body).find((key) => !allowedFields.has(key));
  if (unknownField) {
    throw new AgentRunActivityInputError(`unknown field: ${unknownField}`);
  }

  const apiType = typeof body.type === "string" ? body.type : "";
  if (!(AGENT_RUN_ACTIVITY_TYPES as readonly string[]).includes(apiType)) {
    throw new AgentRunActivityInputError(
      `type must be one of: ${AGENT_RUN_ACTIVITY_TYPES.join(", ")}`,
    );
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > AGENT_RUN_ACTIVITY_TEXT_MAX_LENGTH) {
    throw new AgentRunActivityInputError(
      `text must be 1 to ${AGENT_RUN_ACTIVITY_TEXT_MAX_LENGTH} characters`,
    );
  }

  let link: string | null = null;
  if (body.link !== undefined && body.link !== null) {
    link = typeof body.link === "string" ? body.link.trim() : "";
    if (!link || link.length > AGENT_RUN_ACTIVITY_LINK_MAX_LENGTH) {
      throw new AgentRunActivityInputError(
        `link must be 1 to ${AGENT_RUN_ACTIVITY_LINK_MAX_LENGTH} characters`,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      throw new AgentRunActivityInputError("link must be a valid http(s) URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new AgentRunActivityInputError("link must be a valid http(s) URL");
    }
  }

  const type = apiType.toUpperCase() as AgentRunActivityType;
  const replyToMessageId = typeof body.replyToMessageId === "string" ? body.replyToMessageId.trim() : null;
  if (body.replyToMessageId !== null && body.replyToMessageId !== undefined && (!replyToMessageId || replyToMessageId.length > 100)) {
    throw new AgentRunActivityInputError("replyToMessageId must be 1 to 100 characters");
  }
  if (replyToMessageId && type !== "RESPONSE") throw new AgentRunActivityInputError("replyToMessageId is only valid for response activities");
  if (link && type !== "ACTION") {
    throw new AgentRunActivityInputError("link is only valid for action activities");
  }
  const options =
    body.options === undefined || body.options === null
      ? null
      : parseActivityOptions(body.options);
  if (type === "ELICITATION" && !options) {
    throw new AgentRunActivityInputError(
      "options are required for elicitation activities",
    );
  }
  if (options && type !== "ELICITATION") {
    throw new AgentRunActivityInputError(
      "options are only valid for elicitation activities",
    );
  }

  return { type, text, link, options, replyToMessageId };
}

export function parseAgentRunSelection(value: unknown): string {
  const body = objectRecord(value);
  if (
    !body ||
    Object.keys(body).some((key) => key !== "value") ||
    typeof body.value !== "string"
  ) {
    throw new AgentRunActivityInputError("value is required");
  }
  const selectedValue = body.value.trim();
  if (
    !selectedValue ||
    selectedValue.length > AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH
  ) {
    throw new AgentRunActivityInputError(
      `value must be 1 to ${AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH} characters`,
    );
  }
  return selectedValue;
}

export function storedAgentRunActivityOptions(
  value: unknown,
): AgentRunActivityOption[] | null {
  if (!Array.isArray(value)) return null;
  const options: AgentRunActivityOption[] = [];
  for (const rawOption of value) {
    const option = objectRecord(rawOption);
    if (
      !option ||
      typeof option.value !== "string" ||
      typeof option.label !== "string"
    ) {
      return null;
    }
    options.push({ value: option.value, label: option.label });
  }
  return options.length > 0 ? options : null;
}

export function serializeAgentRunActivity(
  activity: Pick<
    AgentRunActivity,
    | "id"
    | "runId"
    | "type"
    | "text"
    | "link"
    | "options"
    | "selectedValue"
    | "selectedLabel"
    | "selectedAt"
    | "selectedById"
    | "createdAt"
  >,
): SerializedAgentRunActivity {
  return {
    id: activity.id,
    runId: activity.runId,
    type: activity.type.toLowerCase() as SerializedAgentRunActivity["type"],
    text: activity.text,
    link: activity.link,
    options: storedAgentRunActivityOptions(activity.options),
    selectedOption:
      activity.selectedValue && activity.selectedLabel
        ? { value: activity.selectedValue, label: activity.selectedLabel }
        : null,
    selectedAt: activity.selectedAt?.toISOString() ?? null,
    selectedBy: activity.selectedById as UserId | null,
    createdAt: activity.createdAt.toISOString(),
  };
}

export function agentRunActivityMatchesInput(
  activity: Pick<AgentRunActivity, "type" | "text" | "link" | "options">,
  input: AgentRunActivityInput,
): boolean {
  return (
    activity.type === input.type &&
    activity.text === input.text &&
    activity.link === input.link &&
    JSON.stringify(storedAgentRunActivityOptions(activity.options)) ===
      JSON.stringify(input.options)
  );
}
