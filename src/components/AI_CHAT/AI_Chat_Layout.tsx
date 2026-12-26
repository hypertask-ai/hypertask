import React, { useContext, useEffect, useRef } from "react";
import type { ChatContextType } from "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context";
import { useOptionalAiChatContext } from "@/lib/contexts/Multipages/AI_Agent/chatContext";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useRecoilState } from "@/lib/state";
import { aiChatSidebarWidthPxAtom, showQuickTipsAtom } from "@/store";
import { clampAiChatSidebarWidthPx } from "@/lib/configs/style.config";
import { cn } from "@/utils/undoActions/helperFuncs";
import { ChevronLeft } from "lucide-react";
import Tooltip from "@/components/Common/Tooltip";
import { useGlobalUIState } from "@/components/ProviderGlobal/useGlobalUIState";
import { useFlag } from "@/hooks/useFlag";
import { useMobileVisualViewport } from "@/hooks/General/useMobileVisualViewport";
import { useHydrated } from "@/hooks/General/useHydrated";
import { HTPR_8988_CHAT_WINDOW_LAYOUT_FLAG } from "@/lib/flags/definitions/htpr-8988-chat-window-layout";

declare global {
  interface Window {
    __htHandleBack?: () => boolean;
  }
}

const AI_Chat_Sidebar = React.lazy(
  () =>
    import("./AI_Chat_Sidebar").then((module) => ({
      default: module.AI_Chat_Sidebar,
    })),
);
const ChatWindow = React.lazy(
  () =>
    import("./ChatWindow").then((module) => ({
      default: module.ChatWindow,
    })),
);
const RenameChatModal = React.lazy(
  () => import("../Modals/AI_Chat/renameChat.modal"),
);


const AI_Chat_Panels: React.FC = () => {
  const chat = useOptionalAiChatContext();
  return chat ? <ChatPanelsContent chat={chat} /> : null;
};

const ChatPanelsContent = ({ chat }: { chat: ChatContextType }) => {
  const isMbl = useContext(MobileViewContext);
  const [showQuickTips] = useRecoilState(showQuickTipsAtom);
  const {
    isSidebarMode,
    showAiChatInterface,
    showRenameChatModal,
    renameChat,
    currentSession,
    togglePopover,
    minimized,
  } = chat;
  const sideBySide = useFlag(HTPR_8988_CHAT_WINDOW_LAYOUT_FLAG);
  const dockMinimizedTab = minimized && !showQuickTips;
  const phoneViewport = useMobileVisualViewport((isMbl) && showAiChatInterface);
  const hydrated = useHydrated();
  const openerDisabled = !hydrated;
  const { openAIChatInterface, toggleAIChatInterface } = useGlobalUIState();
  const [, setSidebarWidth] = useRecoilState(aiChatSidebarWidthPxAtom);

  useEffect(() => {
    if (!isMbl || !showAiChatInterface || !isSidebarMode) return;
    setSidebarWidth(width => clampAiChatSidebarWidthPx(width, window.innerWidth));
  }, [isMbl, showAiChatInterface, isSidebarMode, setSidebarWidth]);

  const togglePopoverRef = useRef(togglePopover);
  togglePopoverRef.current = togglePopover;
  useEffect(() => {
    if (!isMbl || !showAiChatInterface) return;
    const previous = window.__htHandleBack;
    window.__htHandleBack = () => {
      togglePopoverRef.current();
      return true;
    };
    return () => {
      window.__htHandleBack = previous;
    };
  }, [isMbl, showAiChatInterface]);
  const keyboardOpen = (phoneViewport?.bottomInset ?? 0) > 0;
  const phoneChatTop = phoneViewport
    ? Math.max(0, phoneViewport.layoutHeight - phoneViewport.visibleHeight - phoneViewport.bottomInset)
    : 0;
  const phoneChatScreen = (children: React.ReactNode) => (
    <div
      data-ai-chat-phone-fullscreen=""
      role="dialog"
      aria-label="AI Chat"
      className={cn(
        "fixed inset-x-0 z-toast flex min-h-0 flex-col overflow-hidden bg-ai-chat text-white-black",
        "pt-[env(safe-area-inset-top)]",
        keyboardOpen ? "pb-0" : "pb-[env(safe-area-inset-bottom)]",
      )}
      style={{
        top: phoneChatTop,
        height: phoneViewport ? `${phoneViewport.visibleHeight}px` : "100dvh",
      }}
    >
      {children}
    </div>
  );
  return (
      <React.Suspense fallback={null}>
        {showAiChatInterface && isSidebarMode && isMbl && (
          phoneChatScreen(<AI_Chat_Sidebar inOffcanvas />)
        )}
      {!showAiChatInterface && !isMbl && (
        <button
          tabIndex={-1}
          onClick={openAIChatInterface}
          disabled={openerDisabled}
          aria-busy={openerDisabled || undefined}
          aria-label="Open AI chat"
          className="group fixed right-1 top-2 z-sticky flex h-[20px] items-center justify-center text-text-light-gray hover:text-white-black disabled:cursor-wait"
        >
          <ChevronLeft size={16} strokeWidth={1.75} />
          <Tooltip left={-120} bottom={-8} text="AI chat" keyCombination={["5"]} />
        </button>
      )}
        {showAiChatInterface && isSidebarMode && !isMbl && <AI_Chat_Sidebar />}
        {showAiChatInterface && !isSidebarMode && (
        <>
          {isMbl ? (
            phoneChatScreen(<ChatWindow />)
          ) : sideBySide && chat.chatWindows?.enabled ? null : (
            <div
              className={cn(
                "fixed right-[0.5rem] z-floating",
                dockMinimizedTab ? "bottom-0" : showQuickTips ? "bottom-10" : "bottom-5"
              )}
            >
              <ChatWindow />
            </div>
          )}
        </>
      )}
        {showRenameChatModal && (
          <RenameChatModal
            currentTitle={currentSession?.title ?? ""}
            closeCallback={renameChat}
          />
        )}
      </React.Suspense>
  );
};

export default AI_Chat_Panels;
