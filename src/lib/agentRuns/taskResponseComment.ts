import { getAgentRole, insufficientScopeMessage, roleMeets } from "@/lib/mcp/agents/scopes";
import type { CreateCommentParams } from "@/utils/controllers/comments/commentCreationTypes";
import { toStoredHtml } from "@/utils/helperFunctions/toStoredHtml";
import { AgentRunWriteRoleError } from "./model";
import type { ActivityRunWithContext, AgentRunPrincipal } from "./service";

type TaskResponseCommentSource =
  | { agentRunActivity: NonNullable<CreateCommentParams["agentRunActivity"]> }
  | { agentRunReplayComment: NonNullable<CreateCommentParams["agentRunReplayComment"]> };

export async function postTaskResponseComment(
  principal: AgentRunPrincipal,
  run: ActivityRunWithContext,
  task: NonNullable<ActivityRunWithContext["task"]>,
  text: string,
  source: TaskResponseCommentSource,
): Promise<void> {
  const role = await getAgentRole(principal);
  if (!roleMeets(role, "write")) {
    throw new AgentRunWriteRoleError(insufficientScopeMessage(role, "write"));
  }
  const { createCommentService } = await import(
    "@/utils/controllers/comments/createCommentService",
  );
  await createCommentService({
    text: toStoredHtml(text),
    creatorId: run.agent.user.id,
    taskId: task.id,
    ownerId: task.userId,
    currentUser: run.agent.user,
    agentId: run.agentId,
    accessUserId: principal.userId,
    teamScope: principal.teamScope,
    ...source,
  });
}
