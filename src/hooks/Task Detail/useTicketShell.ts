import { startTransition, useEffect, useState } from "react";
import { reportClientError } from "@/lib/telemetry/reportClientError";

let loadedTicketShell: typeof import("@/components/PageComponents/TaskDetail/InstantTicketShell").default | undefined;
export const loadTicketShell = () => import("@/components/PageComponents/TaskDetail/InstantTicketShell").then((module) => {
  loadedTicketShell = module.default;
}, (error: unknown) => {
  const { message, stack } = error instanceof Error ? error : new Error(String(error));
  reportClientError({ source: "ticket-shell", reportSource: "handled", message, stack });
});

export function useTicketShell(wanted: boolean) {
  const [TicketShell, setTicketShell] = useState(() => loadedTicketShell);
  useEffect(() => {
    if (!wanted || TicketShell) return;
    let cancelled = false;
    void loadTicketShell().then(() => {
      if (!cancelled) setTicketShell(() => loadedTicketShell);
    });
    return () => { cancelled = true; };
  }, [wanted, TicketShell]);
  return TicketShell ?? loadedTicketShell;
}

export function useTicketHydrated(key: string | null, load: () => Promise<unknown>) {
  const [hydrated, setHydrated] = useState<string | null>(null);
  if (hydrated !== null && hydrated !== key) setHydrated(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      void load().then(() => {
        if (!cancelled) startTransition(() => setHydrated(key));
      }, () => {});
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [key, load]);
  return key !== null && hydrated === key;
}
