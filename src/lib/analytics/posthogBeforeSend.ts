import type { CaptureResult } from "posthog-js";

export const createStartupExceptionBuffer = (limit = 5) => {
  const buffered: CaptureResult["properties"][] = [];

  return {
    beforeSend: (
      event: CaptureResult | null,
      identityReady: boolean,
    ): CaptureResult | null => {
      if (identityReady) return event;
      if (event?.event === "$exception" && buffered.length < limit) {
        const properties = { ...event.properties };
        for (const key of [
          "distinct_id", "$user_id", "$device_id", "$is_identified",
          "$session_id", "$window_id", "$groups", "$anon_distinct_id",
        ]) {
          delete properties[key];
        }
        buffered.push(properties);
      }
      return null;
    },
    drain: () => buffered.splice(0),
  };
};
