import { useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) => {
  window.addEventListener("popstate", onChange);
  window.addEventListener("cached-task-detail-navigation", onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("cached-task-detail-navigation", onChange);
  };
};
const browserPath = () => window.location.pathname;
const serverPath = () => null;
const isTicket = (path: string | null) => !!path?.startsWith("/detail/");

export function useShownPath(routerPath: string | null) {
  const path = useSyncExternalStore(subscribe, browserPath, serverPath);
  return path && (isTicket(path) || isTicket(routerPath)) ? path : routerPath;
}
