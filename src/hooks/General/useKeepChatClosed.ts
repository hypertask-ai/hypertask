"use client";

import { useRecoilValue } from "@/lib/state";
import { keepAiChatClosedAtom } from "@/store";
import { AI_CHAT_AUTO_OPEN_KEYS } from "@/lib/aiChat/autoOpenPreferences";
import { useAiChatOpenPreferences } from "./useAiChatOpenPreferences";

export function useKeepChatClosed() {
  const legacySaved = useRecoilValue(keepAiChatClosedAtom);
  const preferences = useAiChatOpenPreferences();
  if (preferences.enabled) {
    const everyAutoOpenOff = AI_CHAT_AUTO_OPEN_KEYS.every((key) => !preferences.values[key]);
    const answerReady = preferences.savedReady !== false;
    return { keepChatClosed: everyAutoOpenOff, ready: preferences.ready && answerReady };
  }
  return { keepChatClosed: legacySaved, ready: true };
}
