import type { UserId } from "@/lib/ids";
import { DEFAULT_CARD_PARTS, readCardParts, shownCardParts } from "@/lib/kanban/cardParts";
import { fetchUserPreferenceController } from "@/utils/controllers/users/fetch_preferences";

export async function savedCardParts(userId: UserId | number) {
  const { status, res } = await fetchUserPreferenceController(userId);
  if (status === 500) return undefined;
  return shownCardParts(readCardParts(res && "cardParts" in res ? res.cardParts : undefined) ?? DEFAULT_CARD_PARTS);
}
