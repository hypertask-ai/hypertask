import { useCallback, useEffect, useRef } from "react";
import axios from "axios";
import { useQueryClient } from "@tanstack/react-query";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG } from "@/lib/flags/definitions/htpr-9686-hide-left-sidebar";
import { isLeftSidebarHidden } from "@/lib/leftSidebar";
import {
  USER_PREFERENCES_QUERY_KEY,
  useGetUserPreferences,
  type IUserPreferences,
} from "@/hooks/General/useGetUserPreferences";

let pendingWrites: Promise<void> = Promise.resolve();
let latestWrite = 0;

export const useLeftSidebarHidden = () => {
  const enabled = useFlag(HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG);
  const { data: preferences, dataUpdatedAt } = useGetUserPreferences(undefined, undefined, { enabled });
  const queryClient = useQueryClient();
  const hidden = isLeftSidebarHidden(enabled, preferences?.leftSidebarHidden);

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
    if (!enabled) return pendingWrites;
    const current =
      queryClient.getQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY)?.leftSidebarHidden === true;
    const next = !current;
    const write = ++latestWrite;
    setHidden(next);
    pendingWrites = pendingWrites
      .then(() => axios.post("/api/users/preferences", { leftSidebarHidden: next }))
      .then(
        () => {
          lastConfirmedRef.current = next;
        },
        () => {
          if (write === latestWrite) setHidden(lastConfirmedRef.current);
        }
      );
    return pendingWrites;
  }, [enabled, queryClient, setHidden]);

  return { enabled, hidden, toggle };
};
