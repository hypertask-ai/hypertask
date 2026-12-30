import { z } from 'zod'
import { TOOL_METADATA } from '../config/tool-metadata'
import { AgentService } from '../lib/services/agent.service'
import type { PortableTool } from '../stateless-http'
import { resolveToolAnnotations } from '../tool-annotations'
import { executeWithService } from '../utils/executeWithService'

const replyParameters = z.object({
  session_id: z.string().min(1).describe('The sessionId returned by the chat inbox.'),
  reply_to_message_id: z.string().min(1).describe('The human message id returned by the chat inbox.'),
  text: z.string().trim().min(1).max(8000).describe('Your reply to the person in this chat.'),
}).strict()

export const chatReplyTool: PortableTool = {
  name: TOOL_METADATA.CHAT_REPLY.name,
  description: TOOL_METADATA.CHAT_REPLY.description,
  parameters: replyParameters,
  annotations: resolveToolAnnotations(TOOL_METADATA.CHAT_REPLY.name),
  outputSchema: {
    type: 'object',
    properties: { success: { type: 'boolean' }, message: { type: 'object' } },
    required: ['message'],
  },
  execute: async (args, token) => executeWithService(token, AgentService, (service, input) => service.chatReply(input), replyParameters.parse(args)),
}
