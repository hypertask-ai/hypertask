import type { UserId } from "@/lib/ids";
import { DEFAULT_CARD_PARTS, resolveCardParts, shownCardParts } from "@/lib/kanban/cardParts";
import { fetchUserPreferenceController } from "@/utils/controllers/users/fetch_preferences";

const SAVED_CARD_PARTS_TIMEOUT_MS = 300;

export async function savedCardParts(userId: UserId | number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = fetchUserPreferenceController(userId).then(({ status, res }) => status === 500
    ? undefined
    : shownCardParts(resolveCardParts("cardParts" in res ? res.cardParts : undefined, undefined) ?? DEFAULT_CARD_PARTS));
  try {
    return await Promise.race([read, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), SAVED_CARD_PARTS_TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}
