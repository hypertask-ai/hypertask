import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { postJson } from "@/lib/httpClient";
import {
  USER_PREFERENCES_QUERY_KEY,
  useGetUserPreferences,
  type IUserPreferences,
} from "@/hooks/General/useGetUserPreferences";
import { settleCardParts, type CardPart, type CardParts } from "@/lib/kanban/cardParts";
import { useFirstScreenSurface } from "@/lib/firstScreen/SurfaceContext";

export const useCardParts = (sentWithPage?: readonly CardPart[]): CardParts | null => {
  const { data, isFetched } = useGetUserPreferences();
  const surface = useFirstScreenSurface();
  const saved = data?.cardParts;
  const boot = surface?.display.cardParts ?? sentWithPage;
  return useMemo(() => settleCardParts(saved, boot, isFetched), [saved, boot, isFetched]);
};

export const useSetCardPart = (shown: CardParts) => {
  const queryClient = useQueryClient();
  const writeParts = (next: CardParts) =>
    queryClient.setQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY, (previous) =>
      previous ? { ...previous, cardParts: next } : previous,
    );
  return async (part: CardPart, value: boolean) => {
    const next: CardParts = { ...shown, [part]: value };
    writeParts(next);
    try {
      await postJson("/api/users/preferences", { cardParts: next });
    } catch {
      writeParts(shown);
    } finally {
      queryClient.invalidateQueries({ queryKey: USER_PREFERENCES_QUERY_KEY });
    }
  };
};
