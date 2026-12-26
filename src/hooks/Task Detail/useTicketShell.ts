import { startTransition, useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { DEFAULT_USER_PREFERENCES, USER_PREFERENCES_QUERY_KEY, type IUserPreferences } from "@/hooks/General/useGetUserPreferences";
import globalConstants from "@/lib/constants";
import { ticketStartFrom } from "@/lib/taskDetail/initialTicketPosition";
import type { ITask } from "@/models/model";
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

const LONGEST_COMMENTS_WAIT_MS = 4000;

const mayStartAtComments = (task: ITask) => task.totalComments !== 0 && task.taskReadStates?.length !== 0;

function readTicketsStartAtTop(queryClient: QueryClient) {
  const { scrollSetting } = queryClient.getQueryData<IUserPreferences>(USER_PREFERENCES_QUERY_KEY) ?? DEFAULT_USER_PREFERENCES;
  return ticketStartFrom({ searchParams: new URLSearchParams(window.location.search), scrollSetting, lastReadAt: new Date(0) }) === "top";
}

function commentsArrived(queryClient: QueryClient, taskId: number) {
  const comments = queryClient.getQueryCache().find({ queryKey: [globalConstants.CommentsTQPrefixKey, taskId] });
  if (readTicketsStartAtTop(queryClient) || !comments?.promise || comments.state.data !== undefined || comments.state.fetchStatus !== "fetching") return undefined;
  return Promise.race([
    Promise.allSettled([comments.promise]),
    new Promise((resolve) => { window.setTimeout(resolve, LONGEST_COMMENTS_WAIT_MS); }),
  ]);
}

export function useTicketHydrated(key: string | null, load: () => Promise<unknown>, task: ITask | undefined) {
  const queryClient = useQueryClient();
  const awaitedTaskId = task && mayStartAtComments(task) ? task.id : undefined;
  const [hydrated, setHydrated] = useState<string | null>(null);
  if (hydrated !== null && hydrated !== key) setHydrated(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      void Promise.all([load(), awaitedTaskId === undefined ? undefined : commentsArrived(queryClient, awaitedTaskId)]).then(() => {
        if (!cancelled) startTransition(() => setHydrated(key));
      }, () => {});
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [key, load, queryClient, awaitedTaskId]);
  return key !== null && hydrated === key;
}
