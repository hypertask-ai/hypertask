import type { z } from 'zod';
import { helpDocsSearchOperation } from '@/lib/mcp/registry/user';

export const SearchHelpDocsInputSchema = helpDocsSearchOperation.request;

export function getSearchHelpDocsBaseSchema() {
  return SearchHelpDocsInputSchema;
}

export type SearchHelpDocsInput = z.infer<typeof SearchHelpDocsInputSchema>;
