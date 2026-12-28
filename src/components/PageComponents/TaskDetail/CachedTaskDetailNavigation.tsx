"use client";

import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { ITask } from "@/models/model";
import type { ProjectId, UserId } from "@/lib/ids";
import { useRecoilValue } from "@/lib/state";
import { currentUserAtom } from "@/store";
import { PRODUCT_PERFORMANCE_READY_EVENT } from "@/lib/analytics/productPerformance";
import { loadTicketShell, useTicketHydrated, useTicketShell } from "@/hooks/Task Detail/useTicketShell";
import { cachedTaskDetailKey, cachedTaskDetailLocation, findCachedTaskDetail, holdPictureOnWayToBoard, leaveTicket, openCachedTaskDetail, shownTicketPath, showNewPicture, type CachedTaskDetailLocation } from "@/lib/navigation/cachedTaskDetail";

let loadedTaskDetail: typeof import("@/components/Modals/SwipeUnread/EmbeddedTaskDetail").default | undefined;
const loadTaskDetail = () => import("@/components/Modals/SwipeUnread/EmbeddedTaskDetail").then((module) => {
  loadedTaskDetail = module.default;
  return module;
});

const subscribeToLocation = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  window.addEventListener("cached-task-detail-navigation", notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener("cached-task-detail-navigation", notify);
  };
};
const browserPathname = () => window.location.pathname;
const serverPathname = () => null;


export default function CachedTaskDetailNavigation({ children, accountId }: {
  children: ReactNode;
  accountId: number | null;
}) {
  const queryClient = useQueryClient();
  const [protectedSource, setProtectedSource] = useState<HTMLDivElement | null>(null);
  const [historyDestination, setHistoryDestination] = useState<{ pathname: string } | null>(null);
  const [boardShell, setBoardShell] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const currentUser = useRecoilValue(currentUserAtom);
  const previousLocation = useRef<CachedTaskDetailLocation | undefined>(undefined);
  const [taskDetail, setTaskDetail] = useState(() => loadedTaskDetail);
  const EmbeddedTaskDetail = taskDetail ?? loadedTaskDetail;
  const nativePathname = useSyncExternalStore(subscribeToLocation, browserPathname, serverPathname);
  useEffect(() => {
    window.dispatchEvent(new window.Event("cached-task-detail-navigation"));
  }, [pathname]);
  const location = cachedTaskDetailLocation(
    nativePathname ?? pathname,
    currentUser?.id === accountId ? accountId : null,
    typeof window === "undefined" ? null : {
      cachedTaskDetail: window.history.state?.cachedTaskDetail ?? previousLocation.current,
    },
  );
  previousLocation.current = location;
  useEffect(() => {
    window.navigation?.addEventListener("navigate", holdPictureOnWayToBoard);
    return () => window.navigation?.removeEventListener("navigate", holdPictureOnWayToBoard);
  }, []);
  useEffect(() => {
    if (historyDestination?.pathname === "/project") return showNewPicture;
    return undefined;
  }, [historyDestination]);
  useEffect(() => {
    if (accountId === null || currentUser?.id !== accountId) return;
    const restoreCachedTask = (event: Event) => {
      const sourcePath = shownTicketPath();
      if (window.location.pathname === "/project" &&
          /^\/detail\/project-\d+\/\d+$/.test(sourcePath ?? "")) {
        (event as CustomEvent<PopStateEvent>).detail.stopImmediatePropagation();
        leaveTicket(() => {
          router.replace(window.location.pathname + window.location.search + window.location.hash);
          flushSync(() => setHistoryDestination({ pathname: window.location.pathname }));
          window.dispatchEvent(new window.Event("cached-task-detail-navigation"));
        });
        return;
      }
      if (window.location.pathname === sourcePath) return;
      const route = window.location.pathname.match(/^\/detail\/project-(\d+)\/(\d+)$/);
      const task = route ? findCachedTaskDetail(queryClient, accountId as UserId, Number(route[1]) as ProjectId, Number(route[2])) : undefined;
      if (!task) {
        if (route) flushSync(() => setHistoryDestination({ pathname: window.location.pathname }));
        return;
      }
      (event as CustomEvent<PopStateEvent>).detail.stopImmediatePropagation();
      flushSync(() => {
        setHistoryDestination({ pathname: window.location.pathname });
        openCachedTaskDetail({
          queryClient, accountId, projectId: task.projectId, uniqueIndex: task.uniqueIndex,
          task, href: window.location.pathname + window.location.search + window.location.hash, replace: true,
        } as Parameters<typeof openCachedTaskDetail>[0]);
      });
    };
    window.addEventListener("cached-task-detail-popstate", restoreCachedTask);
    return () => window.removeEventListener("cached-task-detail-popstate", restoreCachedTask);
  }, [accountId, currentUser?.id, queryClient, router]);
  useEffect(() => {
    if (!location) return;
    const restoreSourceRoute = (event: PopStateEvent) => {
      if (/^\/detail\/project-\d+\/\d+$/.test(window.location.pathname)) return;
      if (!event.state?.__NA || !event.state?.__PRIVATE_NEXTJS_INTERNALS_TREE ||
          cachedTaskDetailLocation(window.location.pathname, accountId, {
            cachedTaskDetail: event.state?.cachedTaskDetail ?? previousLocation.current,
          })) return;
      event.stopImmediatePropagation();
      router.replace(window.location.pathname + window.location.search + window.location.hash);
      router.refresh();
      window.dispatchEvent(new Event("cached-task-detail-navigation"));
    };
    window.addEventListener("popstate", restoreSourceRoute, true);
    return () => window.removeEventListener("popstate", restoreSourceRoute, true);
  }, [location, accountId, router]);
  useEffect(() => {
    if (accountId === null || currentUser?.id !== accountId ||
        !pathname || !["/project", "/my-tasks", "/inbox"].includes(pathname)) return;
    let idle: number | undefined;
    let timer: number | undefined;
    let warming = false;
    let ready = false;
    const warm = () => {
      if (warming) return;
      warming = true;
      void loadTicketShell();
      void loadTaskDetail().catch(() => { warming = false; });
    };
    const onIntent = (event: Event) => {
      if (event.type !== "pointerdown" &&
          !(event.target instanceof Element && event.target.closest('[data-task-card], [id^="task-"][tabindex]'))) return;
      warm();
    };
    const onReady = () => {
      void loadTicketShell();
      return;
    };
    window.addEventListener(PRODUCT_PERFORMANCE_READY_EVENT, onReady);
    document.addEventListener("pointerover", onIntent, { passive: true });
    document.addEventListener("pointerdown", onIntent, { capture: true, passive: true });
    return () => {
      window.removeEventListener(PRODUCT_PERFORMANCE_READY_EVENT, onReady);
      document.removeEventListener("pointerover", onIntent);
      document.removeEventListener("pointerdown", onIntent, true);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [accountId, currentUser?.id, pathname]);
  const task = location && queryClient.getQueryData<ITask>(
    cachedTaskDetailKey(location.accountId, location.taskId),
  );
  useEffect(() => {
    if (location && !task) router.replace(window.location.pathname + window.location.search + window.location.hash);
  }, [location, task, router]);
  const showDetail = !!location && !!task && task.projectId === location.projectId && task.uniqueIndex === location.uniqueIndex;
  const TicketShell = useTicketShell(showDetail);
  const shell = (showDetail) && TicketShell ? <TicketShell task={task} /> : null;
  const hydrated = useTicketHydrated((showDetail) ? `${location.accountId}:${location.taskId}` : null, loadTaskDetail, task || undefined);
  useEffect(() => {
    const nativeDetail = accountId !== null && currentUser?.id === accountId && pathname?.startsWith("/detail/project-");
    if ((!showDetail && !nativeDetail) || EmbeddedTaskDetail) return;
    let cancelled = false;
    void loadTaskDetail().then(({ default: Detail }) => {
      if (!cancelled) {
        setTaskDetail(() => Detail);
      }
    }).catch(() => {
      if (!cancelled) router.replace(window.location.pathname + window.location.search + window.location.hash);
    });
    return () => { cancelled = true; };
  }, [showDetail, EmbeddedTaskDetail, router, accountId, currentUser?.id, pathname]);
  useEffect(() => {
    if (!historyDestination || showDetail || accountId === null || currentUser?.id !== accountId) return;
    let restored = false;
    const restoreDestination = () => {
      if (restored || window.location.pathname !== historyDestination.pathname) return;
      const route = historyDestination.pathname.match(/^\/detail\/project-(\d+)\/(\d+)$/);
      const destination = route && findCachedTaskDetail(queryClient, accountId as UserId, Number(route[1]) as ProjectId, Number(route[2]));
      if (!destination) return;
      restored = true;
      openCachedTaskDetail({
        queryClient, accountId, projectId: destination.projectId, uniqueIndex: destination.uniqueIndex,
        task: destination, href: window.location.pathname + window.location.search + window.location.hash, replace: true,
      } as Parameters<typeof openCachedTaskDetail>[0]);
      setHistoryDestination({ pathname: historyDestination.pathname });
    };
    const unsubscribe = queryClient.getQueryCache().subscribe(restoreDestination);
    restoreDestination();
    return unsubscribe;
  }, [historyDestination, accountId, currentUser?.id, queryClient, showDetail]);
  useEffect(() => {
    if (!historyDestination || historyDestination.pathname === "/project") return;
    const timer = window.setTimeout(() => setHistoryDestination(null), 4000);
    return () => window.clearTimeout(timer);
  }, [historyDestination]);
  useEffect(() => {
    if (historyDestination?.pathname !== "/project") return;
    const clearOnDeparture = () => {
      if (window.location.pathname !== historyDestination.pathname) setHistoryDestination(null);
    };
    clearOnDeparture();
    window.addEventListener("popstate", clearOnDeparture);
    window.addEventListener("cached-task-detail-popstate", clearOnDeparture);
    window.addEventListener("cached-task-detail-navigation", clearOnDeparture);
    return () => {
      window.removeEventListener("popstate", clearOnDeparture);
      window.removeEventListener("cached-task-detail-popstate", clearOnDeparture);
      window.removeEventListener("cached-task-detail-navigation", clearOnDeparture);
    };
  }, [historyDestination, pathname, nativePathname]);
  useEffect(() => {
    if (historyDestination?.pathname !== "/project" || !protectedSource) return;
    const source = protectedSource;
    const boardUrl = window.location.pathname + window.location.search + window.location.hash;
    const timer = window.setTimeout(() => {
      if (window.location.pathname + window.location.search + window.location.hash === boardUrl) window.location.replace(boardUrl);
    }, 6000);
    const revealBoard = () => {
      if (window.location.pathname === historyDestination.pathname &&
          source.querySelector("#kanban-page-container") && !source.querySelector("#title-input")) {
        setBoardShell(true);
        setHistoryDestination(null);
      }
    };
    const observer = new window.MutationObserver(revealBoard);
    observer.observe(source, { childList: true, subtree: true });
    revealBoard();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [historyDestination, protectedSource]);
  const suppressPreviousTask = currentUser?.id === accountId &&
    historyDestination?.pathname === nativePathname;
  if (!showDetail && suppressPreviousTask) {
    return (
      <>
        <div hidden ref={setProtectedSource}><Suspense fallback={null}>{children}</Suspense></div>
        {historyDestination.pathname !== "/project" && <div role="status" data-task-path={historyDestination.pathname} className="flex min-h-full items-center justify-center px-6 text-content text-text-light-gray">
          Loading task…
        </div>}
      </>
    );
  }
  if ((boardShell) && !showDetail) {
    return <><div style={{ display: "contents" }} ref={setProtectedSource}><Suspense fallback={null}>{children}</Suspense></div>{null}</>;
  }
  if (shell && (!hydrated || !EmbeddedTaskDetail)) return shell;
  if (suppressPreviousTask && showDetail && !EmbeddedTaskDetail) return null;
  if (!showDetail || !EmbeddedTaskDetail) return children;
  const detail = (
    <EmbeddedTaskDetail
      key={`${location.accountId}:${location.taskId}`}
      taskId={location.taskId}
      projectId={location.projectId}
      uniqueIndex={location.uniqueIndex}
      initialTask={task}
      embedded={false}
    />
  );
  return <Suspense key={`${location.accountId}:${location.taskId}`} fallback={shell ?? (suppressPreviousTask ? null : children)}>{detail}</Suspense>;
}
