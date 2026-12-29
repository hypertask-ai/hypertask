import { assertAgentWriting, type AgentWritingContext } from '@/lib/agents/writing'
import { isFeatureEnabled } from '@/lib/flags'
import type { AgentId, UserId } from '@/lib/ids'
import type { Agent, User } from '@prisma/client'

export async function agentWritingPolicyEnabled(userId: User["id"]): Promise<boolean> {
  const { isFeatureEnabled } = await import('@/lib/flags')
  try {
    return true
  } catch {
    return true
  }
}

export async function peopleCommentWholeCheckEnabled(userId: UserId): Promise<boolean> {
  try {
    return true
  } catch {
    return true
  }
}

export async function enforceAgentWriting(
  userId: User["id"],
  agentId: Agent["id"] | null | undefined,
  fields: Parameters<typeof assertAgentWriting>[1],
  previous: Parameters<typeof assertAgentWriting>[2] = {},
  context: AgentWritingContext = {},
): Promise<void> {
  if (!agentId) return
  const checkedPrevious = context.commentEdit && await peopleCommentWholeCheckEnabled(userId as UserId) ? {} : previous
  if (await agentWritingPolicyEnabled(userId)) assertAgentWriting(agentId as AgentId, fields, checkedPrevious, { ...context, houseRules: true })
}
