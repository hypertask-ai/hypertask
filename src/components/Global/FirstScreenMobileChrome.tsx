"use client";

import dynamic from "next/dynamic";
import type { IUser } from "@/models/model";
import { useFirstScreenSurface } from "@/lib/firstScreen/SurfaceContext";
import type { UserId } from "@/lib/ids";
import { useRecoilValue } from "@/lib/state";
import { agentChatMobileFullscreenAtom, mobileCommentComposerOpenAtom } from "@/store";
import { loadMobileTopBar } from "./ReadyMobileTopBar";
import { useTicketBarShown } from "@/hooks/General/useTicketBarShown";

const MobileTopBar = dynamic(async () => {
  const { default: TopBar, loadFirstScreenControls } = await loadMobileTopBar();
  const { HeaderStrip } = await loadFirstScreenControls();
  return function SeededTopBar({ currentUser }: { currentUser: IUser; boardUsable?: boolean }) {
    return <TopBar currentUser={currentUser} boardUsable headerStrip={HeaderStrip} />;
  };
});
const MobileTabBar = dynamic(() => import("./MobileTabBar"));

export default function FirstScreenMobileChrome({ currentUser }: { currentUser: IUser }) {
  const snapshot = useFirstScreenSurface(currentUser.id as UserId);
  const fullscreen = useRecoilValue(agentChatMobileFullscreenAtom);
  const composerOpen = useRecoilValue(mobileCommentComposerOpenAtom);
  const ticketBarShown = useTicketBarShown();
  if (!snapshot || fullscreen || ticketBarShown) return null;
  return <>
    <MobileTopBar currentUser={currentUser} boardUsable />
    {snapshot.scope.route === "/project" && !composerOpen && <MobileTabBar currentUserId={currentUser.id} />}
  </>;
}
