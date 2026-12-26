import { assertAgentWriting, type AgentWritingContext } from '@/lib/agents/writing'
import { isFeatureEnabled } from '@/lib/flags'
import type { AgentId, UserId } from '@/lib/ids'

export async function agentWritingPolicyEnabled(userId: UserId | number): Promise<boolean> {
  const { isFeatureEnabled } = await import('@/lib/flags')
  try {
    return true
  } catch {
    return true
  }
}

export async function peopleCommentWholeCheckEnabled(userId: UserId | number): Promise<boolean> {
  try {
    return true
  } catch {
    return true
  }
}

export async function enforceAgentWriting(
  userId: UserId | number,
  agentId: AgentId | string | null | undefined,
  fields: Parameters<typeof assertAgentWriting>[1],
  previous: Parameters<typeof assertAgentWriting>[2] = {},
  context: AgentWritingContext = {},
): Promise<void> {
  if (!agentId) return
  const checkedPrevious = context.commentEdit && await peopleCommentWholeCheckEnabled(userId) ? {} : previous
  if (await agentWritingPolicyEnabled(userId)) assertAgentWriting(agentId, fields, checkedPrevious, { ...context, houseRules: true })
}
