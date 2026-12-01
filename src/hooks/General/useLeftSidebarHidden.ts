import { useCallback } from "react";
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
  const { data: preferences } = useGetUserPreferences(undefined, undefined, { enabled });
  const queryClient = useQueryClient();
  const hidden = isLeftSidebarHidden(enabled, preferences?.leftSidebarHidden);

  const setHidden = useCallback(
    (value: boolean) =>
      queryClient.setQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY, (old) =>
        old ? { ...old, leftSidebarHidden: value } : old
      ),
    [queryClient]
  );

  const toggle = useCallback(() => {
    if (!enabled) return pendingWrites;
    const current =
      queryClient.getQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY)?.leftSidebarHidden === true;
    const write = ++latestWrite;
    setHidden(!current);
    pendingWrites = pendingWrites
      .then(() => axios.post("/api/users/preferences", { leftSidebarHidden: !current }))
      .then(
        () => undefined,
        () => {
          if (write === latestWrite) setHidden(current);
        }
      );
    return pendingWrites;
  }, [enabled, queryClient, setHidden]);

  return { enabled, hidden, toggle };
};
