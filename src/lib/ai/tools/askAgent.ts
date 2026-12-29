import { tool } from "ai";
import { z } from "zod";
import { getAccessibleAgentBoard, getBoardAgentMembers } from "@/utils/controllers/agents/boardMembers";
import { askFleetAgent } from "@/app/api/ai/chat/stream/fleetAsk";
import type { AgentId, ProjectId } from "@/lib/ids";

import type { ToolContext } from "./context";

export function createAskAgentTool(context: ToolContext) {
  const { sendStatus, body, user } = context;
  return {
    hypertask_ask_agent: tool({
      description:
        "Ask one of the board's AI agents, which are domain experts with knowledge beyond the board such as wiki or compliance knowledge, a question.",
      inputSchema: z.object({
        agent_id: z.string(),
        question: z.string(),
      }),
      execute: async (input) => {
        try {
          sendStatus("hypertask_ask_agent");
          const boardId = Number(body.default_context?.project_id) as ProjectId;

          if (!Number.isInteger(boardId) || boardId <= 0) {
            return {
              success: false,
              error: "No board context is available for this agent request.",
            };
          }

          if (!(await getAccessibleAgentBoard(boardId, user.id))) {
            return {
              success: false,
              error: "Board not found or access denied.",
            };
          }

          const boardAgents = await getBoardAgentMembers(boardId, user.id);
          if (!boardAgents.some((row) => row.agent.id === input.agent_id)) {
            return {
              success: false,
              error: "That agent is not a member of this board.",
            };
          }

          return askFleetAgent({
            agentId: input.agent_id as AgentId,
            question: input.question,
            context: {
              boardId,
              taskId: body.default_context?.task_id,
              requesterName: user.displayName || undefined,
            },
          });
        } catch (error) {
          console.error("[AI chat ask agent]", error);
          return { success: false, error: "The agent request failed." };
        }
      },
    }),
  };
}
