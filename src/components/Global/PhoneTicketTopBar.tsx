"use client";

import { useCallback, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useRecoilValue, useSetRecoilState } from "@/lib/state";
import { phoneTicketBackAtom, phoneTicketBarSlotAtom } from "@/store";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10923_THUMB_BUTTONS_FLAG } from "@/lib/flags/definitions/htpr-10923-thumb-buttons";
import { cn } from "@/utils/undoActions/helperFuncs";
import { MOBILE_TARGET, PRESS_FEEDBACK } from "@/lib/configs/general.config";

export default function PhoneTicketTopBar({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const titleBesideBack = useFlag(HTPR_10923_THUMB_BUTTONS_FLAG);
  const back = useRecoilValue(phoneTicketBackAtom);
  const setSlot = useSetRecoilState(phoneTicketBarSlotAtom);
  const titleRef = useCallback((title: HTMLDivElement | null) => setSlot((slot) => ({ ...slot, title })), [setSlot]);
  const actionsRef = useCallback((actions: HTMLDivElement | null) => setSlot((slot) => ({ ...slot, actions })), [setSlot]);

  const goBack = () => {
    if (back) return back.run();
    if (window.history.length > 2) return router.back();
    router.push(`/project?id=${pathname?.match(/^\/detail\/project-(\d+)/)?.[1] ?? ""}`);
  };

  return (
    <header
      data-testid="mobile-top-bar"
      data-phone-ticket-text={titleBesideBack ? "" : undefined}
      className={cn(
        "fixed inset-x-0 top-0 z-floating flex items-center gap-1 px-[6px] md:hidden",
        titleBesideBack
          ? "pointer-events-none has-[[data-title-away]]:pointer-events-auto has-[[data-title-away]]:bg-containerBackground [&_button]:pointer-events-auto"
          : "bg-containerBackground",
      )}
      style={{ height: "calc(48px + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}
    >
      {titleBesideBack && <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[env(safe-area-inset-top)] bg-taskDetal-container" />}
      <button type="button" aria-label="Back" onClick={goBack} className={`${MOBILE_TARGET} ${PRESS_FEEDBACK} text-white-black`}>
        <ArrowLeft size={18} strokeWidth={1.75} />
      </button>
      <div ref={titleRef} className="flex min-w-0 flex-1 items-center" />
      {children}
      <div
        ref={actionsRef}
        className={cn("flex w-[88px] shrink-0 items-center [&>div]:h-11 [&>div]:w-11 [&>div]:bg-transparent", titleBesideBack && "hidden")}
      />
    </header>
  );
}
