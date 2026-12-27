import { useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) => {
  window.addEventListener("popstate", onChange);
  window.addEventListener("cached-task-detail-navigation", onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("cached-task-detail-navigation", onChange);
  };
};
const openTicketPath = () => window.history.state?.cachedTaskDetail ? window.location.pathname : null;
const serverPath = () => null;

export function useOpenTicketPath() {
  return useSyncExternalStore(subscribe, openTicketPath, serverPath);
}
