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

  const toggle = useCallback(async () => {
    if (!enabled) return;
    const current =
      queryClient.getQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY)?.leftSidebarHidden === true;
    setHidden(!current);
    try {
      await axios.post("/api/users/preferences", { leftSidebarHidden: !current });
    } catch {
      setHidden(current);
    }
  }, [enabled, queryClient, setHidden]);

  return { enabled, hidden, toggle };
};
