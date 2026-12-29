import { useMemo, useRef, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const TICKET_PATH = /^\/detail\//;

const subscribeToAddress = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  window.addEventListener("cached-task-detail-navigation", notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener("cached-task-detail-navigation", notify);
  };
};
const boardSearchInAddress = () => window.location.pathname === "/project" ? window.location.search : null;
const noAddressOnServer = () => null;

export const boardSearchDuringTicketRoute = (
  routerPathname: string | null | undefined,
  addressSearch: string | null,
  lastBoardSearch: string | null,
): string | null =>
  TICKET_PATH.test(routerPathname ?? "") ? addressSearch ?? lastBoardSearch : null;

export const addressNamesAnotherBoard = (
  address: Pick<Location, "pathname" | "search">,
  slugs: string | number,
): boolean => {
  if (address.pathname !== "/project") return false;
  const addressBoardId = Number(new URLSearchParams(address.search).get("id"));
  return Number.isSafeInteger(addressBoardId) && addressBoardId > 0 && addressBoardId !== Number(slugs);
};

export function useBoardSearchParams() {
  const routerPathname = usePathname();
  const routerSearchParams = useSearchParams();
  const addressSearch = useSyncExternalStore(subscribeToAddress, boardSearchInAddress, noAddressOnServer);
  const lastBoardSearch = useRef<string | null>(null);
  const heldSearch = boardSearchDuringTicketRoute(routerPathname, addressSearch, lastBoardSearch.current);
  lastBoardSearch.current = heldSearch ?? routerSearchParams?.toString() ?? null;
  const heldSearchParams = useMemo(() => heldSearch === null ? null : new URLSearchParams(heldSearch), [heldSearch]);
  return heldSearchParams ?? routerSearchParams;
}
