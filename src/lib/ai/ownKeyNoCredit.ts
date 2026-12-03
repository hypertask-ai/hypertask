import { classifySafeProviderError } from "@/app/api/ai/_lib/aiFunding";
import { ownKeyProviderName } from "@/lib/ai/chatStream/errors";
import { HTPR_9762_OWN_KEY_NO_CREDIT_FLAG } from "@/lib/flags/definitions/htpr-9762-own-key-no-credit";

export const OWN_KEY_NO_CREDIT_ERROR_NAME = "OwnKeyNoCreditError";

export async function ownKeyNoCreditRefusal(
  provider: string | null | undefined,
  error: unknown,
  userId: number,
) {
  const name = ownKeyProviderName(provider);
  if (!name || classifySafeProviderError(error) !== "credit_exhausted") return null;
  const enabled = await import("@/lib/flags")
    .then(({ isFeatureEnabled }) => isFeatureEnabled(HTPR_9762_OWN_KEY_NO_CREDIT_FLAG, userId))
    .catch(() => false);
  if (!enabled) return null;
  const refusal = new Error(
    `Your ${name} key has no credit left. Top it up, or change it in Settings, AI, Bring your own key.`,
  );
  refusal.name = OWN_KEY_NO_CREDIT_ERROR_NAME;
  return refusal;
}
