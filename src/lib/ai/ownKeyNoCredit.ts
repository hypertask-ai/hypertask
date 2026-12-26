import { classifySafeProviderError } from "@/app/api/ai/_lib/aiFunding";
import { ownKeyProviderName } from "@/lib/ai/chatStream/errors";
import type { UserId } from "@/lib/ids";

export const OWN_KEY_NO_CREDIT_ERROR_NAME = "OwnKeyNoCreditError";

export async function ownKeyNoCreditRefusal(
  provider: string | null | undefined,
  error: unknown,
  userId: UserId | number,
) {
  const name = ownKeyProviderName(provider);
  if (!name || classifySafeProviderError(error) !== "credit_exhausted") return null;
  const enabled = await import("@/lib/flags")
    .then(() => Promise.resolve(true))
    .catch((loadError: unknown) => {
      console.warn("[ownKeyNoCredit] Flags module failed to load", loadError instanceof Error ? loadError.name : "unknown");
      return false;
    });
  if (!enabled) return null;
  const refusal = new Error(
    `Your ${name} key has no credit left. Top it up, or change it in Settings, AI, Bring your own key.`,
  );
  refusal.name = OWN_KEY_NO_CREDIT_ERROR_NAME;
  return refusal;
}
