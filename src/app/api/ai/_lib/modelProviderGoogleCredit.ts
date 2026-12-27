import { aiModelOptions } from "@/lib/aiModelOptions";

export const PLATFORM_GOOGLE_USAGE_PROVIDER = "platform:google";
export const GOOGLE_CREDIT_EXHAUSTED_COOLDOWN_SECONDS = 15 * 60;
const GOOGLE_CREDIT_EXHAUSTED_REDIS_KEY = "ai-funding:google-credit-exhausted-until";
const SKIP_THOUGHT_SIGNATURE = { google: { thought_signature: "skip_thought_signature_validator" } };

let creditExhaustedUntil = 0;

export function platformGoogleApiKey(): string | undefined {
  return process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim() || undefined;
}

export function toDirectGoogleModelId(gatewaySlug: string): string | undefined {
  if (!gatewaySlug.startsWith("google/")) return undefined;
  const option = aiModelOptions.find(({ model }) => model === gatewaySlug);
  return option && (option.directModel ?? gatewaySlug.slice("google/".length));
}

export async function recordGoogleCreditExhausted(now = new Date()): Promise<void> {
  creditExhaustedUntil = now.getTime() + GOOGLE_CREDIT_EXHAUSTED_COOLDOWN_SECONDS * 1000;
  try {
    const { getRedis } = await import("@/lib/redis");
    const redis = await getRedis();
    await redis.set(
      GOOGLE_CREDIT_EXHAUSTED_REDIS_KEY,
      String(creditExhaustedUntil),
      "EX",
      GOOGLE_CREDIT_EXHAUSTED_COOLDOWN_SECONDS,
    );
  } catch (error) {
    console.warn("[ai/google-credit] Could not save the credit cooldown", error instanceof Error ? error.name : "unknown");
  }
}

export async function isGoogleCreditExhaustedCooldownActive(now = new Date()): Promise<boolean> {
  if (creditExhaustedUntil > now.getTime()) return true;
  try {
    const { getRedis } = await import("@/lib/redis");
    const redis = await getRedis();
    const until = Number(await redis.get(GOOGLE_CREDIT_EXHAUSTED_REDIS_KEY));
    if (Number.isFinite(until) && until > now.getTime()) {
      creditExhaustedUntil = until;
      return true;
    }
  } catch (error) {
    console.warn("[ai/google-credit] Could not read the credit cooldown", error instanceof Error ? error.name : "unknown");
  }
  return false;
}

function isGoogleCreditExhausted(status: number, body: string): boolean {
  return status === 402 || /credits?\b.{0,40}\b(depleted|exhausted)|spending cap/i.test(body);
}

function withThoughtSignatures(body: string): string {
  const payload = JSON.parse(body) as { messages?: Array<{ tool_calls?: Array<Record<string, unknown>> }> };
  for (const message of payload.messages ?? []) {
    const firstCall = message.tool_calls?.[0];
    if (firstCall) firstCall.extra_content ??= SKIP_THOUGHT_SIGNATURE;
  }
  return JSON.stringify(payload);
}

export async function fetchGoogleDirect(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const body = typeof init?.body === "string" ? withThoughtSignatures(init.body) : init?.body;
  const response = await fetch(input, { ...init, body });
  if (!response.ok && isGoogleCreditExhausted(response.status, await response.clone().text())) {
    await recordGoogleCreditExhausted();
  }
  return response;
}
