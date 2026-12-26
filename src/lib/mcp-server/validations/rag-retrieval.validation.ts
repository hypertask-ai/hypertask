import type { z } from 'zod'
import { ragRetrievalOperation } from '@/lib/mcp/registry/user'

export const RagRetrievalInputSchema = ragRetrievalOperation.request

export function getRagRetrievalBaseSchema() {
  return RagRetrievalInputSchema
}

export type RagRetrievalInput = z.infer<typeof RagRetrievalInputSchema>
