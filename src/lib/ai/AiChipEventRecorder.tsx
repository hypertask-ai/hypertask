"use client";

import { useEffect } from "react";

import { AI_CHIP_SIGNAL, createAiChipRecorder, isAiChipSignal, type AiChipEventPayload } from "@/lib/ai/chipEvents";
import { getCookieConsent } from "@/lib/cookieConsent";

function postChipEvent(payload: AiChipEventPayload) {
  if (getCookieConsent() === "essential") return;
  void fetch("/api/ai/chip-events", {
    method: "POST",
    credentials: "include",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch((error: unknown) => {
    console.warn("[ai-chip-events] record failed", error instanceof Error ? error.message : "unknown");
  });
}

export function AiChipEventRecorder() {
  useEffect(() => {
    const recorder = createAiChipRecorder(postChipEvent);
    const onSignal = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (isAiChipSignal(detail)) recorder.handle(detail);
    };
    const onLeave = () => recorder.leave();
    window.addEventListener(AI_CHIP_SIGNAL, onSignal);
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.removeEventListener(AI_CHIP_SIGNAL, onSignal);
      window.removeEventListener("pagehide", onLeave);
    };
  }, []);

  return null;
}
