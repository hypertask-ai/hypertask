import type { ProjectId } from "@/lib/ids";
import { useEffect, useRef } from "react";
import {
  connectRealtimeClient,
  releaseRealtimeClientIfIdle,
  retainRealtimeChannel,
} from "@/lib/realtime/client";
import { BOARD_EVENT, boardChannel } from "@/lib/realtime/shared";
import {
  markRealtimeRequestStarted,
  runRealtimeReconciliation,
} from "@/lib/realtime/latencyCanary";

export const createCalendarRealtimeEventHandler = (
  refresh: (trigger: "event") => void,
) => {
  return () => refresh("event");
};

export function useCalendarRealtime(
  accountId: number,
  projectIds: number[],
  onReconcile: (trigger: "realtime") => void | boolean | Promise<void | boolean>,
): void {
  const wasConnected = useRef(false);
  const reconcileRef = useRef(onReconcile);

  useEffect(() => {
    reconcileRef.current = onReconcile;
  }, [onReconcile]);

  useEffect(() => {
    if (projectIds.length === 0) return;

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    const refresh = (trigger: "event" | "reconnect" = "event") => {
      void runRealtimeReconciliation({
        accountId,
        surface: "calendar",
        trigger,
        reconcile: () => {
          const reconciliation = reconcileRef.current("realtime");
          return reconciliation instanceof Promise
            ? markRealtimeRequestStarted(reconciliation)
            : reconciliation;
        },
      });
    };

    void (async () => {
      const client = await connectRealtimeClient();
      if (!client) return;
      if (cancelled) {
        releaseRealtimeClientIfIdle(client);
        return;
      }

      const channels = projectIds.map((id) => {
        const channel = retainRealtimeChannel(client, boardChannel(id as ProjectId));
        const onBoardEvent = createCalendarRealtimeEventHandler(refresh);
        channel.bind(BOARD_EVENT, onBoardEvent);
        return channel;
      });

      if (client.connection.state === "connected") wasConnected.current = true;
      const onConnected = () => {
        if (wasConnected.current) refresh("reconnect");
        wasConnected.current = true;
      };
      client.connection.bind("connected", onConnected);

      unsubscribe = () => {
        client.connection.unbind("connected", onConnected);
        for (const channel of channels) channel.release();
      };
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };

  }, [accountId, projectIds.map((id) => id).join(",")]);
}
