import type { AgentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import type { ReasoningEffort } from "@/app/api/ai/_lib/reasoningEffort";
import type { TAiProviderOptions } from "@/lib/aiModelOptions";
import type { AiUsageRecord } from "./aiUsage";

export class AiGatewayKeyRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiGatewayKeyRequiredError";
  }
}

export type ModelProviderId =
  "claude" | "openai" | "openrouter" | "gateway" | "custom";

export type AiGatewayFeature =
  | "chat"
  | "summary"
  | "task-questions"
  | "editor"
  | "task-writer"
  | "hyper-mentioned"
  | "generate-image"
  | "custom-instructions"
  | "smart-label"
  | "jev-duplicate"
  | "jev-inbox"
  | "jev-auto-model"
  | "onboarding-board"
  | "status-update"
  | "suggest-reply";

export type AiProviderOptions = TAiProviderOptions;

export type AiGatewayTags = {
  teamId?: TeamId | string | null;
  projectId?: ProjectId | number | null;
  userId?: UserId | number | null;
  taskId?: TaskId | number | null;
  agentId?: AgentId | string | null;
};

export type GatewayTaggedProviderOptions = AiProviderOptions & {
  gateway: {
    tags: string[];
    models?: string[];
  };
};

export type RuntimeProvider = { provider?: string; modelId?: string; usageContext?: ModelUsageContext };

export type ModelUsageContext = Partial<Pick<AiUsageRecord,
  "userId" | "teamId" | "projectId" | "taskId" | "agentId" | "feature" | "provider" | "promptId" | "promptVersion"
>> & {
  autoTokenPassModels?: readonly string[];
  initiatingUserId?: UserId | number | null;
  trustedChatSessionId?: string | null;
  promptCachingEnabled?: Promise<boolean>;
  reasoningFeature?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  userReasoning?: boolean;
};
