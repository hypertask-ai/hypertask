import type { Agent, Project, Task, User } from "@prisma/client";
import { includedAllowanceError, isOwnKeyAuthFailure } from "@/lib/ai/chatStream/errors";
import { parseAgentId, parseProjectId, parseTaskId } from "@/lib/ids";
import type { AiChatTurnOutcome } from "@/lib/telemetry/aiChatObservability";

const ROUTE = "/api/ai/chat/stream";

export type AiChatRequestLogInput = {
  requestId: string;
  userId: User["id"];
  projectId?: Project["id"] | null;
  taskId?: Task["id"] | null;
  agentId?: Agent["id"] | null;
  model: string;
  provider: string;
  outcome: AiChatTurnOutcome;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  error?: unknown;
};

export type AiChatFailureStory = {
  name: string;
  message: string;
  why: string;
  fix: string;
};

function errorName(error: unknown) {
  if (error && typeof error === "object" && "name" in error) {
    if (typeof error.name === "string" && error.name.trim()) return error.name.trim();
  }
  return error === undefined || error === null ? "NoError" : "Error";
}

export function aiChatFailureStory(
  error: unknown,
  provider?: string | null,
): AiChatFailureStory {
  const name = errorName(error);
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "The AI chat turn failed without a message.";
  const message = "The AI chat turn failed.";

  if (includedAllowanceError(error)) {
    return {
      name: "SharedAiAllowanceExceededError",
      message,
      why: "The team used up its included AI allowance for this period.",
      fix: "Raise the team AI allowance in Settings, AI usage, or wait for the next period.",
    };
  }
  if (isOwnKeyAuthFailure(provider, error) || name === "AiProviderAuthenticationError") {
    return {
      name: "AiProviderAuthenticationError",
      message,
      why: "The AI provider rejected the key used for this turn.",
      fix: "Update the key in Settings, AI, bring your own key, then ask again.",
    };
  }
  if (name === "ForcedTeamKeyError") {
    return {
      name: "ForcedTeamKeyError",
      message,
      why: "A team rule forced a shared key and the provider refused the call.",
      fix: "Check the team AI key in Settings, AI, then ask again.",
    };
  }
  if (/deadline|timed out|timeout/i.test(raw)) {
    return {
      name: "TimeoutError",
      message,
      why: "The turn ran past the time limit for one reply.",
      fix: "Ask a smaller question or split it into two turns.",
    };
  }
  if (name.startsWith("Prisma")) {
    return {
      name: "PrismaError",
      message,
      why: "A database call inside the turn failed.",
      fix: "Ask again. If it repeats, check database health for this deployment.",
    };
  }
  return {
    name: "Error",
    message,
    why: "The AI chat turn stopped unexpectedly.",
    fix: "Ask again. Use the request ID to find related diagnostics.",
  };
}

export function buildAiChatRequestEvent(input: AiChatRequestLogInput) {
  const projectId = parseProjectId(input.projectId);
  const taskId = parseTaskId(input.taskId);
  const agentId = parseAgentId(input.agentId);
  const event: Record<string, unknown> = {
    method: "POST",
    path: ROUTE,
    requestId: input.requestId,
    outcome: input.outcome,
    durationMs: input.durationMs,
    user: { id: input.userId },
    ai: {
      model: input.model,
      provider: input.provider,
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
    },
  };
  if (projectId.ok) event.project = { id: projectId.value };
  if (taskId.ok) event.ticket = { id: taskId.value };
  if (agentId.ok) event.agent = { id: agentId.value };
  if (input.outcome === "failed") {
    event.error = aiChatFailureStory(input.error, input.provider);
  }
  return event;
}
