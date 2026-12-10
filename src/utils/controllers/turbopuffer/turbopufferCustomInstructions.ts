import turbopuffer, { turbopufferNamespaces } from "@/lib/turbopuffer";
import { buildCustomInstructionSearchFilters } from "@/app/api/ai/_lib/boardMemoryContract";
import {
  customInstructionFileRowId,
  normalizeCustomInstructionFileRow,
} from "./turbopufferFormatHelpers";
import {
  CUSTOM_INSTRUCTION_FILE_INCLUDE_ATTRIBUTES,
  customInstructionFileNamespaceSchema,
  type TurbopufferCustomInstructionFileRow,
} from "./turbopufferSchemas";
import { CUSTOM_INSTRUCTION_MAX_CHUNKS } from "./turbopufferRowBuilders";
import type { TurbopufferSearchNamespace } from "./turbopufferTypes";

import type * as turbopufferHelper from "./turbopufferHelper";

const DEFAULT_CUSTOM_INSTRUCTION_FILE_LIST_LIMIT = 100;

type SearchCustomInstructionFilesParams = {
  searchQuery: string;
  projectId: number;
  topK?: number;
  keywordOnly?: boolean;
  includeBoardMemory?: boolean;
};

type CustomInstructionFileHelpers = Pick<
  typeof turbopufferHelper,
  "embedRowsForWrite" | "deleteDocsInTurbopuffer" | "embedQueryForSearch" | "getMultiQueryRows"
>;

export function createCustomInstructionFileStore({
  embedRowsForWrite,
  deleteDocsInTurbopuffer,
  embedQueryForSearch,
  getMultiQueryRows,
}: CustomInstructionFileHelpers) {
  async function upsertCustomInstructionFileRowsToTurbopuffer(
    rows: TurbopufferCustomInstructionFileRow[],
    options: {
      beforeWrite?: () => Promise<void>;
      disableBackpressure?: boolean;
    } = {}
  ) {
    if (rows.length === 0) return;

    const { rows: rowsWithVectors, hasVectors } = await embedRowsForWrite(
      rows,
      "turbopuffer custom instruction file upsert"
    );

    if (!hasVectors) {
      console.error(
        `turbopuffer custom instruction file upsert skipped: embeddings unavailable for ${rows.length} row(s)`
      );
      return;
    }

    await options.beforeWrite?.();

    return turbopuffer
      .namespace(turbopufferNamespaces.customInstructionFile.name)
      .write({
        upsert_rows: rowsWithVectors,
        distance_metric: "cosine_distance",
        schema: customInstructionFileNamespaceSchema,
        ...(options.disableBackpressure ? { disable_backpressure: true } : {}),
      });
  }

  async function deleteCustomInstructionFileInTurbopuffer(args: {
    projectId: number;
    source: string;
  }) {
    const deletes = Array.from(
      { length: CUSTOM_INSTRUCTION_MAX_CHUNKS },
      (_, chunkIndex) =>
        customInstructionFileRowId(args.projectId, args.source, chunkIndex)
    );

    return deleteDocsInTurbopuffer(
      turbopufferNamespaces.customInstructionFile.name,
      deletes
    );
  }

  async function searchCustomInstructionFiles({
    searchQuery,
    projectId,
    topK = 10,
    keywordOnly = false,
    includeBoardMemory = false,
  }: SearchCustomInstructionFilesParams): Promise<
    TurbopufferCustomInstructionFileRow[]
  > {
    const query = searchQuery.trim();
    if (!query || !Number.isInteger(projectId)) return [];

    const filters = buildCustomInstructionSearchFilters(
      projectId,
      includeBoardMemory
    );
    const queryVector = keywordOnly
      ? null
      : await embedQueryForSearch(query, "turbopuffer searchCustomInstructionFiles", [projectId]);

    if (queryVector) {
      try {
        const response = await (turbopuffer.namespace(turbopufferNamespaces.customInstructionFile.name) as TurbopufferSearchNamespace)
          .query({
            queries: [
              {
                rank_by: ["vector", "ANN", queryVector],
                top_k: topK,
                filters,
                include_attributes: CUSTOM_INSTRUCTION_FILE_INCLUDE_ATTRIBUTES,
              },
              {
                rank_by: [
                  "searchText",
                  "BM25",
                  query,
                  { last_as_prefix: true },
                ],
                top_k: topK,
                filters,
                include_attributes: CUSTOM_INSTRUCTION_FILE_INCLUDE_ATTRIBUTES,
              },
            ],
            rerank_by: ["RRF"],
          });

        return getMultiQueryRows<TurbopufferCustomInstructionFileRow>(response).map(
          normalizeCustomInstructionFileRow
        );
      } catch (error) {
        console.error(
          "turbopuffer searchCustomInstructionFiles hybrid error, falling back to BM25:",
          error
        );
      }
    }

    try {
      const response = await (turbopuffer.namespace(turbopufferNamespaces.customInstructionFile.name) as TurbopufferSearchNamespace)
        .query({
          rank_by: ["searchText", "BM25", query, { last_as_prefix: true }],
          top_k: topK,
          filters,
          include_attributes: CUSTOM_INSTRUCTION_FILE_INCLUDE_ATTRIBUTES,
        });

      return (
        (response.rows ?? []) as TurbopufferCustomInstructionFileRow[]
      ).map(normalizeCustomInstructionFileRow);
    } catch (error) {
      console.error("turbopuffer searchCustomInstructionFiles error:", error);
      return [];
    }
  }

  async function listCustomInstructionFileRows(args: {
    projectId: number;
    fileType: string;
    topK?: number;
  }) {
    if (!Number.isInteger(args.projectId) || !args.fileType) return [];

    try {
      const response = await (turbopuffer.namespace(turbopufferNamespaces.customInstructionFile.name) as TurbopufferSearchNamespace)
        .query({
          rank_by: ["updatedAt", "desc"],
          top_k: args.topK ?? DEFAULT_CUSTOM_INSTRUCTION_FILE_LIST_LIMIT,
          filters: [
            "And",
            [
              ["projectId", "Eq", args.projectId],
              ["fileType", "Eq", args.fileType],
            ],
          ],
          include_attributes: CUSTOM_INSTRUCTION_FILE_INCLUDE_ATTRIBUTES,
        });

      return (
        (response.rows ?? []) as TurbopufferCustomInstructionFileRow[]
      ).map(normalizeCustomInstructionFileRow);
    } catch (error) {
      console.error("turbopuffer listCustomInstructionFileRows error:", error);
      throw error;
    }
  }
  return {
    upsertCustomInstructionFileRowsToTurbopuffer,
    deleteCustomInstructionFileInTurbopuffer,
    searchCustomInstructionFiles,
    listCustomInstructionFileRows,
  };
}
