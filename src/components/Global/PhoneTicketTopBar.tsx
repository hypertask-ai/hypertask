"use client";

import { useCallback, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useRecoilValue, useSetRecoilState } from "@/lib/state";
import { phoneTicketBackAtom, phoneTicketBarSlotAtom } from "@/store";
import { MOBILE_TARGET, PRESS_FEEDBACK } from "@/lib/configs/general.config";

export default function PhoneTicketTopBar({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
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
      className="fixed inset-x-0 top-0 z-floating flex items-center gap-1 bg-containerBackground px-[6px] md:hidden"
      style={{ height: "calc(48px + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}
    >
      <button type="button" aria-label="Back" onClick={goBack} className={`${MOBILE_TARGET} ${PRESS_FEEDBACK} text-white-black`}>
        <ArrowLeft size={18} strokeWidth={1.75} />
      </button>
      <div ref={titleRef} className="flex min-w-0 flex-1 items-center" />
      {children}
      <div
        ref={actionsRef}
        className="flex w-[88px] shrink-0 items-center [&>div]:h-11 [&>div]:w-11 [&>div]:bg-transparent"
      />
    </header>
  );
}
