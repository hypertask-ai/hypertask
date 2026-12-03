import { useFlag, useFlagReady } from "@/hooks/useFlag";
import { HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG, HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG } from "@/lib/flags/keys";
import { useEffect, useRef } from "react";
import { useRecoilValue } from "@/lib/state";
import { aiChatAutoOpenSuppressedAtom, keepAiChatClosedAtom } from "@/store";
import { TAiModal } from "@/models/AI_Task_writer_model";
import { focusAiChatEditorForRequest, isEditableElement } from "@/utils/aiChat/focusRequestWindow";
import { IChatMessage } from "@/models/model";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import { readChatOpenForSession, writeChatOpenForSession } from "@/lib/aiChat/chatOpenSession";
import type { useAiChatState } from "./useAiChatState";
import type { useAiChatAttachments } from "./useAiChatAttachments";
import { MOBILE_VIEWPORT_MAX_PX } from "./aiChatShared";

type Context = Pick<ReturnType<typeof useAiChatState>, "setAiOption" | "contextList" | "setContextList" | "editor" | "streamingSessionRef" | "showAiChatInterface" | "aiChatExplicitOpenAt" | "setAiChatExplicitOpenAt" | "setChatMounted" | "hasAttemptedRestoreRef" | "currentUser" | "setShowAIChat" | "messageListRef" | "setShowScrollUpIndicator" | "toggleCreateTaskGlobally" | "inViewObject" | "setShowRenameChatModal" | "currentSession" | "updateSessionTitle" | "setAiChatAutoOpenSuppressed"> &
  Pick<ReturnType<typeof useAiChatAttachments>, "handleCancelStream">;

export function useAiChatPresentation(context: Context) {
  const aiChatOpenSwitchesEnabled = useFlag(HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG);
  const aiChatOpenSwitchesReady = useFlagReady(HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG);
  let legacyAutoOpenReady = false;
  if (!aiChatOpenSwitchesEnabled) legacyAutoOpenReady = aiChatOpenSwitchesReady;
  const keepAiChatClosedEnabled = useFlag(HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG);
  const keepAiChatClosedReady = useFlagReady(HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG);
  const savedKeepAiChatClosed = useRecoilValue(keepAiChatClosedAtom);
  const chatAutoOpenReady = !savedKeepAiChatClosed || keepAiChatClosedReady;
  let keepAiChatClosed = false;
  if (keepAiChatClosedEnabled) keepAiChatClosed = savedKeepAiChatClosed;
  const aiChatAutoOpenSuppressed = useRecoilValue(aiChatAutoOpenSuppressedAtom);
  const {
  setAiOption, contextList, setContextList, editor, handleCancelStream,
  streamingSessionRef, showAiChatInterface, aiChatExplicitOpenAt, setAiChatExplicitOpenAt, setChatMounted,
  hasAttemptedRestoreRef, currentUser, setShowAIChat, messageListRef, setShowScrollUpIndicator,
  toggleCreateTaskGlobally, inViewObject, setShowRenameChatModal, currentSession, updateSessionTitle,
  setAiChatAutoOpenSuppressed,
  } = context;


  const dropDownButtonAICallback = (selectedAiModel: TAiModal) => {
    setAiOption(selectedAiModel);
  };

  function handleRemoveContext(index: number) {
    const updatedContext = contextList.filter((x: any, idx) => idx !== index);
    setContextList(updatedContext);
  }

  function handleAddContext() {
    editor?.commands.focus("end");
    editor?.commands.insertContent(editor?.isEmpty ? "@" : " @");
  }

  const cancelContextRef = useRef({
    handleCancelStream,
  });
  useEffect(() => {
    cancelContextRef.current = {
      handleCancelStream,
    };
  });

  useEffect(() => {
    return () => {
      if (streamingSessionRef.current) cancelContextRef.current.handleCancelStream();
    };
  }, []);

  useEffect(() => {
    if (!showAiChatInterface) return;
    const active = document.activeElement as HTMLElement | null;
    const focused = focusAiChatEditorForRequest(editor, aiChatExplicitOpenAt, active);
    if (
      aiChatExplicitOpenAt !== null &&
      (focused || isEditableElement(active))
    ) {
      setAiChatExplicitOpenAt(null);
    }
  }, [
    showAiChatInterface,
    editor,
    aiChatExplicitOpenAt,
    setAiChatExplicitOpenAt,
  ]);

  useEffect(() => {
    setChatMounted(showAiChatInterface);
  }, [showAiChatInterface]);

  useEffect(() => {
    if (!legacyAutoOpenReady || !chatAutoOpenReady || hasAttemptedRestoreRef.current || !currentUser?.id) return;
    hasAttemptedRestoreRef.current = true;
    if (window.innerWidth < MOBILE_VIEWPORT_MAX_PX) return;
    if (!keepAiChatClosed && !aiChatAutoOpenSuppressed && readChatOpenForSession()) {
      setChatMounted(true);
      setShowAIChat(true);
    }
  }, [currentUser?.id, legacyAutoOpenReady, chatAutoOpenReady, keepAiChatClosed, aiChatAutoOpenSuppressed]);

  useEffect(() => {
    if (!hasAttemptedRestoreRef.current) return;
    writeChatOpenForSession(showAiChatInterface);
  }, [showAiChatInterface]);

  const handleMessageListScroll = (element?: HTMLElement | null) => {
    const target = element ?? messageListRef.current;
    if (!target) {
      setShowScrollUpIndicator(false);
      return;
    }

    const { scrollTop, scrollHeight, clientHeight } = target;

    if (scrollTop + clientHeight >= scrollHeight - 4) {
      setShowScrollUpIndicator(false);
    } else {
      setShowScrollUpIndicator(true);
    }
  };

  const registerMessageListRef = (element: HTMLDivElement | null) => {
    messageListRef.current = element;
  };

  const scrollMessagesToBottom = (behavior: ScrollBehavior = "smooth") => {
    const target = messageListRef.current;
    if (!target) return;
    target.scrollTo({
      top: target.scrollHeight,
      behavior,
    });
  };

  async function copyResponse(message: IChatMessage) {
    try {
      const html = message.content?.toString() ?? "";
      const doc = new window.DOMParser().parseFromString(html, "text/html");
      const plain = doc.body.textContent ?? "";

      if (
        navigator.clipboard &&
        typeof navigator.clipboard.write === "function"
      ) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plain], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(plain);
      }

      if (message.role === "human") {
        toast.success(`Query copied to clipboard`);
      } else {
        toast.success(`Response copied to clipboard`);
      }
    } catch (error) {
      notifyError(error, { action: "copy-chat-response", fallback: "Unable to copy response", bucket: "user" });
    }
  }

  function createTaskFromResponse(message: IChatMessage) {
    const content = message.content;

    toggleCreateTaskGlobally({
      sectionId: inViewObject?.sectionId!,
      sectionTitle: inViewObject.sectionTitle ?? "",
      position: "top",
      prefilledDescription: `${content}`,
    });
  }

  const toggleRenameChatModal = () => setShowRenameChatModal((prev) => !prev);

  const openDockedChat = () => {
    setAiChatAutoOpenSuppressed(false);
    setAiChatExplicitOpenAt(Date.now());
    setChatMounted(true);
    setShowAIChat(true);
  };

  const renameChat = (newTitle: string) => {
    const sessionId = currentSession?.id;
    if (!sessionId) {
      notifyError(new Error("No chat selected yet. Please try again in a moment."), { action: "rename-chat", fallback: "No chat selected yet. Please try again in a moment.", bucket: "user" });
      setShowRenameChatModal(false);
      return;
    }
    updateSessionTitle(sessionId, newTitle);
    setShowRenameChatModal(false);
  };
  return {
  dropDownButtonAICallback, handleRemoveContext, handleAddContext, handleMessageListScroll, registerMessageListRef,
  scrollMessagesToBottom, copyResponse, createTaskFromResponse, toggleRenameChatModal, renameChat, openDockedChat,
  };
}
