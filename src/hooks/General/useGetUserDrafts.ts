import { IDraft, IProject, ITask } from "@/models/model";
import { useQuery } from "@tanstack/react-query";
import { postJsonWithResponse } from "@/lib/httpClient";
import { useMemo, useState } from "react";

export const USER_DRAFTS_QUERY_KEY = (userId: number | undefined) =>
  ["drafts for user:", userId] as const;

export type IUserDraft = Omit<IDraft, "task"> & {
  task: Pick<
    ITask,
    | "id"
    | "title"
    | "projectId"
    | "uniqueIndex"
    | "ticketNumber"
    | "status"
    | "section"
  > & {
    project?: Pick<IProject, "id" | "title" | "name"> | null;
  };
};

export const getUserDrafts = async () => {
  const response = await postJsonWithResponse("/api/drafts/getUserDrafts");
  if (response.status === 200) return response.data as IUserDraft[];
  return [];
};

export const useGetUserDrafts = (
  userId: number | undefined,
  initialData?: IUserDraft[]
) => {
  const [seededAt] = useState(() => Date.now());
  const query = useQuery({
    queryKey: USER_DRAFTS_QUERY_KEY(userId),
    queryFn: getUserDrafts,
    enabled: Boolean(userId),
    refetchOnWindowFocus: true,
    refetchOnMount: (initialData) ? false : true,
    staleTime: 30 * 1000,
    gcTime: 60 * 1000 * 60,
    initialData: initialData ?? [],
    ...((initialData) ? { initialDataUpdatedAt: seededAt } : {}),
  });

  const draftTaskIds = useMemo(
    () => new Set((query.data ?? []).map((draft) => draft.taskId)),
    [query.data]
  );

  return {
    ...query,
    drafts: query.data ?? [],
    draftTaskIds,
  };
};
