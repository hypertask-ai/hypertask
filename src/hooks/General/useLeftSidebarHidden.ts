import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isLeftSidebarHidden } from "@/lib/leftSidebar";
import {
  USER_PREFERENCES_QUERY_KEY,
  useGetUserPreferences,
  type IUserPreferences,
} from "@/hooks/General/useGetUserPreferences";

let pendingWrites: Promise<void> = Promise.resolve();
let latestWrite = 0;

const saveLeftSidebarHidden = async (leftSidebarHidden: boolean) => {
  const response = await fetch("/api/users/preferences", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ leftSidebarHidden }),
  });
  if (!response.ok) throw new Error("Unable to save left sidebar");
};

export const useLeftSidebarHidden = () => {
  const { data: preferences, dataUpdatedAt } = useGetUserPreferences();
  const queryClient = useQueryClient();
  const hidden = isLeftSidebarHidden(preferences?.leftSidebarHidden);

  const setHidden = useCallback(
    (value: boolean) =>
      queryClient.setQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY, (old) =>
        old ? { ...old, leftSidebarHidden: value } : old
      ),
    [queryClient]
  );

  const lastConfirmedRef = useRef(preferences?.leftSidebarHidden === true);
  const confirmedAtRef = useRef(dataUpdatedAt);

  useEffect(() => {
    if (confirmedAtRef.current === dataUpdatedAt) return;
    confirmedAtRef.current = dataUpdatedAt;
    lastConfirmedRef.current = preferences?.leftSidebarHidden === true;
  }, [dataUpdatedAt, preferences?.leftSidebarHidden]);

  const toggle = useCallback(() => {
    const current =
      queryClient.getQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY)?.leftSidebarHidden === true;
    const next = !current;
    const write = ++latestWrite;
    setHidden(next);
    pendingWrites = pendingWrites
      .then(() => saveLeftSidebarHidden(next))
      .then(
        () => {
          lastConfirmedRef.current = next;
        },
        () => {
          if (write === latestWrite) setHidden(lastConfirmedRef.current);
        }
      );
    return pendingWrites;
  }, [queryClient, setHidden]);

  return { hidden, toggle };
};
