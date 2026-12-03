import type { CaptureResult } from "posthog-js";

export const waitForPostHogIdentity = (
  event: CaptureResult | null,
  identityReady: boolean,
): CaptureResult | null =>
  identityReady || event?.event === "$exception" ? event : null;
