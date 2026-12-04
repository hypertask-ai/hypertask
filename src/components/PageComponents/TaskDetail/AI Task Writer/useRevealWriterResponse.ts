import { useEffect, type RefObject } from "react";

export function useRevealWriterResponse(
  panelRef: RefObject<HTMLElement | null>,
  hasResponse: boolean,
  isMobile: boolean,
) {

  useEffect(() => {
    if ((isMobile) || !hasResponse) return;
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [isMobile, hasResponse, panelRef]);
}
