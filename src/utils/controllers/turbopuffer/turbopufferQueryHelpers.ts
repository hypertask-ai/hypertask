import turbopuffer, { turbopufferNamespaces } from "@/lib/turbopuffer";
import {
  combineFilters,
  normalizeTaskRow,
  normalizeCommentRow,
  dateValue,
} from "./turbopufferFormatHelpers";
import {
  TASK_INCLUDE_ATTRIBUTES,
  COMMENT_INCLUDE_ATTRIBUTES,
  type TurbopufferTaskRow,
  type TurbopufferCommentRow,
} from "./turbopufferSchemas";
import type { SearchBm25RankBy, TurbopufferSearchNamespace } from "./turbopufferTypes";
import type { TicketSearchQuery } from "@/utils/controllers/search/rankHits";

export const buildTaskBm25RankBy = (query: string): SearchBm25RankBy => [
  "Sum",
  [
    ["Product", [4, ["title", "BM25", query, { last_as_prefix: true }]]],
    [
      "Product",
      [2, ["ticketNumber", "BM25", query, { last_as_prefix: true }]],
    ],
    ["searchText", "BM25", query, { last_as_prefix: true }],
  ],
];

export const buildCommentBm25RankBy = (query: string): SearchBm25RankBy => [
  "Sum",
  [
    [
      "Product",
      [2, ["commentText", "BM25", query, { last_as_prefix: true }]],
    ],
    ["searchText", "BM25", query, { last_as_prefix: true }],
  ],
];

export async function searchTaskRowsWithBm25(
  query: string,
  topK: number,
  filters: unknown[] | undefined
): Promise<TurbopufferTaskRow[]> {
  const response = await (turbopuffer.namespace(turbopufferNamespaces.task.name) as TurbopufferSearchNamespace)
    .query({
      rank_by: buildTaskBm25RankBy(query),
      top_k: topK,
      filters,
      include_attributes: TASK_INCLUDE_ATTRIBUTES,
    });

  return ((response.rows ?? []) as TurbopufferTaskRow[]).map(
    normalizeTaskRow
  );
}

export async function searchExactTaskRowsByTicket(
  ticketQuery: TicketSearchQuery | null,
  projectFilter: unknown[],
  statusFilter: unknown[] | null
): Promise<TurbopufferTaskRow[]> {
  if (!ticketQuery) return [];

  try {
    const response = await (turbopuffer.namespace(turbopufferNamespaces.task.name) as TurbopufferSearchNamespace)
      .query({
        filters: combineFilters([
          projectFilter,
          statusFilter,
          ["uniqueIndex", "Eq", ticketQuery.uniqueIndex],
        ]),
        include_attributes: TASK_INCLUDE_ATTRIBUTES,
        top_k: 20,
      });

    const rows = ((response.rows ?? []) as TurbopufferTaskRow[]).map(
      normalizeTaskRow
    );

    if (!ticketQuery.prefix) return rows;

    const dashedTicketNumber =
      `${ticketQuery.prefix}-${ticketQuery.uniqueIndex}`.toLowerCase();
    const compactTicketNumber =
      `${ticketQuery.prefix}${ticketQuery.uniqueIndex}`.toLowerCase();

    return rows.filter((row) => {
      const ticketNumber = row.ticketNumber.toLowerCase();
      return (
        ticketNumber === dashedTicketNumber ||
        ticketNumber.replace(/-/g, "") === compactTicketNumber
      );
    });
  } catch (error) {
    console.error("turbopuffer searchTasks exact lookup error:", error);
    return [];
  }
}

export function pinExactTaskRows(
  exactRows: TurbopufferTaskRow[],
  searchRows: TurbopufferTaskRow[],
  topK: number
): TurbopufferTaskRow[] {
  if (topK <= 0) return [];

  const seenIds = new Set<string>();
  const rows: TurbopufferTaskRow[] = [];

  for (const row of [...exactRows, ...searchRows]) {
    if (seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    rows.push(row);
    if (rows.length >= topK) break;
  }

  return rows;
}

export async function searchCommentRowsWithBm25(
  query: string,
  topK: number,
  filters: unknown[] | undefined,
  limit: number,
  groupByTask: boolean,
  preserveRanking: boolean
): Promise<TurbopufferCommentRow[]> {
  const response = await (turbopuffer.namespace(turbopufferNamespaces.comment.name) as TurbopufferSearchNamespace)
    .query({
      rank_by: buildCommentBm25RankBy(query),
      top_k: topK,
      filters,
      include_attributes: COMMENT_INCLUDE_ATTRIBUTES,
    });

  const rows = (response.rows ?? []) as TurbopufferCommentRow[];
  return groupByTask ? normalizeAndGroupCommentRows(rows, limit, preserveRanking) : rows.map(normalizeCommentRow);
}

export function getMultiQueryRows<T>(response: unknown): T[] {
  const result = response as {
    results?: Array<{
      rows?: T[];
    }>;
  };

  return result.results?.[0]?.rows ?? [];
}

export function normalizeAndGroupCommentRows(
  commentRows: TurbopufferCommentRow[],
  limit: number,
  preserveRanking: boolean
): TurbopufferCommentRow[] {
  const rows = commentRows.map(normalizeCommentRow);
  if (!preserveRanking) {
    rows.sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt));
  }

  const seenTaskIds = new Set<string>();
  const groupedRows: TurbopufferCommentRow[] = [];

  for (const row of rows) {
    if (seenTaskIds.has(row.taskId)) continue;
    seenTaskIds.add(row.taskId);
    groupedRows.push(row);
    if (groupedRows.length >= limit) break;
  }

  return groupedRows;
}
