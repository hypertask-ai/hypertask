import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getJsonWithResponse, postJson } from "@/lib/httpClient";
import type { TAiModelPreferences } from "@/lib/aiModelPreferences";
import type { BoardSortMode } from "@/lib/configs/boardSortMode.config";
import type { ISnippet } from "@/lib/snippets";
import type {
  DisplayAvatar,
  MentionPreference,
  ScrollSetting,
} from "@prisma/client";
import type { CalendarViewsPreference } from "@/models/Calendar/model";
import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";
import { useHydrated } from "@/hooks/General/useHydrated";

export interface IUserPreferences {
  displayAvatar: DisplayAvatar;
  commentsStacked: boolean;
  shareReadReceipts: boolean;
  scrollSetting: ScrollSetting;
  notification: boolean;
  notificationPreference: MentionPreference;
  aiModelPreferences?: TAiModelPreferences | null;
  snippets: ISnippet[];
  muteAnnouncements: boolean;
  playGifs: boolean;
  autoDescriptionSuggestions: boolean;
  dictationLanguage: string;
  inboxAdvanceOnSend: boolean;
  inboxSplitsOverflowHidden?: boolean;
  emojiFrequency?: Record<string, number> | null;
  calendarViews: CalendarViewsPreference | null;
  boardSortMode?: BoardSortMode | null;
  aiChatOpenNewTickets?: boolean | null;
  aiChatOpenTickets?: boolean | null;
  aiChatOpenBoards?: boolean | null;
  cardParts?: unknown;
  leftSidebarHidden?: boolean;
}

export const DEFAULT_USER_PREFERENCES: IUserPreferences = {
  displayAvatar: "Hidden",
  commentsStacked: false,
  shareReadReceipts: false,
  scrollSetting: "Bottom",
  notification: false,
  notificationPreference: "direct",
  aiModelPreferences: null,
  snippets: [],
  muteAnnouncements: false,
  playGifs: true,
  autoDescriptionSuggestions: true,
  dictationLanguage: "en",
  inboxAdvanceOnSend: true,
  inboxSplitsOverflowHidden: false,
  emojiFrequency: null,
  calendarViews: null,
  boardSortMode: null,
  aiChatOpenNewTickets: null,
  aiChatOpenTickets: null,
  aiChatOpenBoards: null,
  leftSidebarHidden: false,
};

export const USER_PREFERENCES_QUERY_KEY = ["user-preferences"] as const;

export const useGetUserPreferences = (
  queryKey: readonly string[] = USER_PREFERENCES_QUERY_KEY,
  initialData?: IUserPreferences,
  options?: { enabled?: boolean },
) => {
  return useQuery({
    queryKey,
    queryFn: () => fetchUserPreference(false),
    enabled: options?.enabled ?? true,
    ...(useHydrated()
      ? {}
      : { queryKey: [...queryKey, "hydrating"], enabled: false }),
    initialData: initialData ?? DEFAULT_USER_PREFERENCES,
    initialDataUpdatedAt: initialData ? undefined : 0,
    refetchOnWindowFocus: false,
    staleTime: 5 * 60 * 1000,
  });
};

export const useAnnouncementMute = () => {
  const { data: preferences } = useGetUserPreferences();
  const queryClient = useQueryClient();
  const muted = !!preferences?.muteAnnouncements;

  const setMutedOptimistic = (value: boolean) =>
    queryClient.setQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY, (old) =>
      old ? { ...old, muteAnnouncements: value } : old
    );

  const toggleMute = async () => {
    const current =
      queryClient.getQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY)
        ?.muteAnnouncements ?? muted;
    const next = !current;
    setMutedOptimistic(next);
    try {
      await postJson("/api/users/preferences", { muteAnnouncements: next });
    } catch {
      setMutedOptimistic(current);
    } finally {
      queryClient.invalidateQueries({ queryKey: USER_PREFERENCES_QUERY_KEY });
    }
  };

  return { muted, toggleMute };
};

export const fetchUserPreference = async (
  useDefaultOnError = true,
): Promise<IUserPreferences> => {
  try {
    const bootstrapped =
      await consumeEarlyAppShellBootstrapSlice<IUserPreferences>("preferences");
    if (bootstrapped && !Array.isArray(bootstrapped)) return bootstrapped;

    const response = await getJsonWithResponse("/api/users/preferences");
    if (response.status == 200) {
      return response.data.settings as IUserPreferences;
    } else {
      console.error("🚀 ~ fetchUserPreference ~ error:", response.data.error);
      return response.data.settings as IUserPreferences;
    }
  } catch (error) {
    console.log("🚀 ~ fetchUserPreference ~ error:", error);
    if (!useDefaultOnError) throw error;
    return DEFAULT_USER_PREFERENCES;
  }
};
