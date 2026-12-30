import { z } from 'zod'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { TOOL_METADATA } from '../config/tool-metadata'
import { AgentService } from '../lib/services/agent.service'
import type { PortableTool } from '../stateless-http'
import { resolveToolAnnotations } from '../tool-annotations'
import { executeWithService } from '../utils/executeWithService'
import { chatReplyTool } from './chat-reply.tool'

export const chatInboxTool: PortableTool = {
  name: TOOL_METADATA.CHAT_INBOX.name,
  description: TOOL_METADATA.CHAT_INBOX.description,
  parameters: z.object({}).strict(),
  annotations: resolveToolAnnotations(TOOL_METADATA.CHAT_INBOX.name),
  outputSchema: {
    type: 'object',
    properties: { success: { type: 'boolean' }, messages: { type: 'array', items: { type: 'object' } } },
    required: ['messages'],
  },
  execute: async (_args, token) => executeWithService(token, AgentService, (service) => service.chatInbox(), undefined),
}

const chatToolNames = new Set([chatInboxTool.name, chatReplyTool.name])

export async function appendAgentChatTools(
  tools: readonly PortableTool[],
  ctx: McpAuthContext | undefined,
): Promise<PortableTool[]> {
  if (!ctx?.agentId || ctx.management) return [...tools]
  return [...tools.filter((tool) => !chatToolNames.has(tool.name)), chatInboxTool, chatReplyTool]
}
