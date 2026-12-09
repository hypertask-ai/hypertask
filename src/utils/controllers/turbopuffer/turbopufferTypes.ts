import type { NamespaceQueryParams } from "@turbopuffer/turbopuffer/resources/namespaces";

import type turbopuffer from "@/lib/turbopuffer";

type Bm25Clause = [string, "BM25", string, { last_as_prefix: boolean }];

export type SearchBm25RankBy = [
  "Sum",
  (Bm25Clause | ["Product", [number, Bm25Clause]])[],
];

export type SearchQueryParams = Omit<NamespaceQueryParams, "filters" | "rank_by" | "rerank_by"> & {
  filters?: unknown[];
  rank_by?: NamespaceQueryParams["rank_by"] | SearchBm25RankBy;
  queries?: SearchQueryParams[];
  rerank_by?: ["RRF"];
};

type SearchNamespace = ReturnType<typeof turbopuffer.namespace>;

export type TurbopufferSearchNamespace = SearchNamespace & {
  query(params: SearchQueryParams): ReturnType<SearchNamespace["query"]>;
};
