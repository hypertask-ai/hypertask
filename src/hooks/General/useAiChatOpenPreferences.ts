"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import axios from "axios";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRecoilState, useRecoilValue } from "@/lib/state";
import { aiChatAutoOpenPreferencesAtom, currentUserAtom } from "@/store";
import { useFlag, useFlagReady } from "@/hooks/useFlag";
import { HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG } from "@/lib/flags/definitions/htpr-7650-ai-chat-open-switches";
import { HTPR_9245_CHAT_WAITS_FOR_SAVED_SWITCHES_FLAG } from "@/lib/flags/definitions/htpr-9245-chat-waits-for-saved-switches";
import { AI_CHAT_AUTO_OPEN_DEFAULTS, AI_CHAT_AUTO_OPEN_KEYS, readLocalAiChatAutoOpenPreferences, type AiChatAutoOpenKey, type AiChatAutoOpenPreferences } from "@/lib/aiChat/autoOpenPreferences";
import { useHydrated } from "./useHydrated";
import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
import { USER_PREFERENCES_QUERY_KEY, fetchUserPreference, useGetUserPreferences, type IUserPreferences } from "./useGetUserPreferences";

let preferenceWrites: Promise<unknown> = Promise.resolve();

const savedAiChatOpenSwitchesQueryKey = (userId: number | undefined) =>
  ["user-preferences", "ai-chat-auto-open", String(userId ?? "anonymous")] as const;

export function useAiChatOpenPreferences() {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  const enabled = useFlag(HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG);
  const flagReady = useFlagReady(HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG);
  const waitsForSavedSwitches = useFlag(HTPR_9245_CHAT_WAITS_FOR_SAVED_SWITCHES_FLAG);
  const hydrated = useHydrated();
  const user = useRecoilValue(currentUserAtom);
  const [saved, setSaved] = useRecoilState(aiChatAutoOpenPreferencesAtom);
  const queryClient = useQueryClient();
  const migrated = useMemo(() => hydrated ? readLocalAiChatAutoOpenPreferences() : AI_CHAT_AUTO_OPEN_DEFAULTS, [hydrated, user?.id]);
  const values = user?.id ? { ...migrated, ...saved[user.id] } : migrated;
  const accountCopyHeld = Boolean(user?.id && saved[user.id]);
  const { isError: savedSwitchesUnavailable } = useGetUserPreferences(dedupe ? USER_PREFERENCES_QUERY_KEY : savedAiChatOpenSwitchesQueryKey(user?.id), undefined, {
    enabled: waitsForSavedSwitches && enabled && hydrated && flagReady && !!user?.id && !accountCopyHeld,
  });
  const savedReady = !waitsForSavedSwitches || !user?.id || accountCopyHeld || savedSwitchesUnavailable;
  const setPreference = useCallback((key: AiChatAutoOpenKey, value: boolean) => {
    if (!enabled || !user?.id) return;
    setSaved((previous) => ({ ...previous, [user.id]: { ...migrated, ...previous[user.id], [key]: value } }));
    queryClient.setQueryData<IUserPreferences>(dedupe ? USER_PREFERENCES_QUERY_KEY : savedAiChatOpenSwitchesQueryKey(user.id), (previous) =>
      previous ? { ...previous, [key]: value } : previous);
    preferenceWrites = preferenceWrites
      .then(() => axios.post("/api/users/preferences", { [key]: value }))
      .catch(() => {});
  }, [enabled, user?.id, migrated, setSaved, queryClient, dedupe]);
  return { enabled, flagReady, savedReady, ready: hydrated && flagReady, values, setPreference };
}

export function useSyncAiChatOpenPreferences() {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  const { enabled, ready } = useAiChatOpenPreferences();
  const user = useRecoilValue(currentUserAtom);
  const [saved, setSaved] = useRecoilState(aiChatAutoOpenPreferencesAtom);
  const queryKey = useMemo(() => dedupe ? USER_PREFERENCES_QUERY_KEY : savedAiChatOpenSwitchesQueryKey(user?.id), [dedupe, user?.id]);
  const { data, dataUpdatedAt, isSuccess } = useQuery({ queryKey, queryFn: () => fetchUserPreference(false), enabled: enabled && ready && !!user?.id, staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false, select: (data: IUserPreferences) => Object.fromEntries(AI_CHAT_AUTO_OPEN_KEYS.map(key => [key, data[key]])) as Pick<IUserPreferences, AiChatAutoOpenKey> });
  const attempted = useRef(new Set<string>());
  const applied = useRef<{ userId: number; data: Pick<IUserPreferences, AiChatAutoOpenKey> } | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || !ready || !user?.id || !isSuccess || !dataUpdatedAt || !data) return;
    const last = applied.current;
    if (last && last.userId === user.id && last.data === data) return;
    applied.current = { userId: user.id, data };
    const local = { ...readLocalAiChatAutoOpenPreferences(), ...saved[user.id] };
    const next: AiChatAutoOpenPreferences = { ...local };
    const missing: Partial<AiChatAutoOpenPreferences> = {};
    for (const key of AI_CHAT_AUTO_OPEN_KEYS) {
      if (typeof data[key] === "boolean") next[key] = data[key];
      else if (data[key] === null && !attempted.current.has(`${user.id}:${key}`)) {
        attempted.current.add(`${user.id}:${key}`);
        missing[key] = local[key];
      }
    }
    setSaved((previous) => ({ ...previous, [user.id]: next }));
    if (Object.keys(missing).length) {
      void axios.post("/api/users/preferences", { aiChatOpenIfUnset: missing })
        .then(() => queryClient.invalidateQueries({ queryKey }))
        .catch(() => {});
    }
  }, [enabled, ready, user?.id, isSuccess, dataUpdatedAt, data, saved, setSaved, queryClient, queryKey]);
}
