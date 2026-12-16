import { useRef } from "react";
import type { Editor } from "@tiptap/react";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7612_COMMENT_SLASH_SIDEBAR_FLAG } from "@/lib/flags/definitions/htpr-7612-comment-slash-sidebar";
import { IComment } from "@/models/model";
import { useRecoilState, useRecoilValue, useSetRecoilState } from "@/lib/state";
import {
  showAIChatInterfaceAtom,
  aiChatAutoOpenSuppressedAtom,
  aiChatExplicitOpenAtAtom,
  aiChatEditTaskIdAtom,
  inViewObjectAtom,
  isAiChatSidebarModeAtom,
} from "@/store";
import { useOptionalAiChatContext } from "@/lib/contexts/Multipages/AI_Agent/chatContext";
import { wrapBlockQuote } from "@/utils/helperFunctions/TaskDetail";

export function useCommentToAiChat() {
  const commentSlashSidebar = useFlag(HTPR_7612_COMMENT_SLASH_SIDEBAR_FLAG);
  const {
    editor,
    handleSendMessage,
    showAiChatInterface,
    isTyping,
    chatHistoryReady,
    startNewSession,
    restoreChat,
    currentSession,
  } = useOptionalAiChatContext() ?? {};
  const [chatOpen, setShowAiChatInterface] = useRecoilState(showAIChatInterfaceAtom);
  const [, setAiChatAutoOpenSuppressed] = useRecoilState(
    aiChatAutoOpenSuppressedAtom
  );
  const [, setAiChatExplicitOpenAt] = useRecoilState(aiChatExplicitOpenAtAtom);
  const setEditTaskId = useSetRecoilState(aiChatEditTaskIdAtom);
  const setSidebarMode = useSetRecoilState(isAiChatSidebarModeAtom);
  const inViewObject = useRecoilValue(inViewObjectAtom);
  const taskInViewRef = useRef(inViewObject?.taskId);
  taskInViewRef.current = inViewObject?.taskId;
  const editRequestRef = useRef(0);
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const startNewSessionRef = useRef(startNewSession);
  startNewSessionRef.current = startNewSession;
  const restoreChatRef = useRef(restoreChat);
  restoreChatRef.current = restoreChat;
  const currentSessionRef = useRef(currentSession);
  currentSessionRef.current = currentSession;
  const sendingRef = useRef(false);
  const isTypingRef = useRef(isTyping);
  const chatHistoryReadyRef = useRef(chatHistoryReady);
  const handleSendMessageRef = useRef(handleSendMessage);
  isTypingRef.current = isTyping;
  chatHistoryReadyRef.current = chatHistoryReady;
  handleSendMessageRef.current = handleSendMessage;

  const editorRef = useRef(editor);
  editorRef.current = editor;
  const withEditor = async (fn: (e: Editor) => void, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (!editorRef.current && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    if (editorRef.current) fn(editorRef.current);
    return !!editorRef.current;
  };

  const openChat = () => {
    setAiChatAutoOpenSuppressed(false);
    if (!showAiChatInterface) {
      setAiChatExplicitOpenAt(Date.now());
      setShowAiChatInterface(true);
    }
  };

  const waitForSession = async (timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (!chatHistoryReadyRef.current && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return chatHistoryReadyRef.current;
  };

  const copyCommentToAiChat = (comment?: IComment) => {
    const creator = comment?.creator;
    if (!creator) return;
    openChat();
    void withEditor((e) => {
      e.commands.insertContent(
        wrapBlockQuote(comment.text, creator, true)
      );
      e.commands.focus();
    });
  };

  const summarizeComment = async (comment?: IComment) => {
    const creator = comment?.creator;
    if (!creator) return;
    if (sendingRef.current || isTypingRef.current) return;
    sendingRef.current = true;
    try {
      openChat();
      const [editorReady, sessionReady] = await Promise.all([
        withEditor((e) => {
          e.commands.setContent(
            wrapBlockQuote(comment.text, creator, true) +
              "<p>Summarize this comment concisely.</p>"
          );
          e.commands.focus();
        }),
        waitForSession(),
      ]);
      if (!editorReady || !sessionReady || isTypingRef.current) return;
      await handleSendMessageRef.current?.();
    } finally {
      sendingRef.current = false;
    }
  };

  const summarizeTicket = async () => {
    if (sendingRef.current || isTypingRef.current) return;
    sendingRef.current = true;
    try {
      openChat();
      if (!(await waitForSession())) return;
      if (isTypingRef.current) return;
      await handleSendMessageRef.current?.(
        "Summarize the current task. First say what it is in one or two lines, then where it stands in one line, then up to three bullets for what is still open. No Next action line. No flag names, pull request numbers, screen sizes, or owner names."
      );
    } finally {
      sendingRef.current = false;
    }
  };

  const editTicketWithAi = async (taskId: number) => {
    if (taskId <= 0) return;
    const request = ++editRequestRef.current;
    setEditTaskId(null);
    setSidebarMode(true);
    chatOpenRef.current = true;
    openChat();
    if (!(await waitForSession()) || !startNewSessionRef.current || !chatOpenRef.current || taskInViewRef.current !== taskId || request !== editRequestRef.current) return;
    const session = await startNewSessionRef.current();
    if (!session || !chatOpenRef.current || request !== editRequestRef.current || taskInViewRef.current !== taskId) return;
    restoreChatRef.current?.();
    setEditTaskId(taskId);
    setAiChatExplicitOpenAt(Date.now());
  };

  const runCommentSkill = async (taskId: number, prompt: string, commentText: string) => {
    if (taskId <= 0) return false;
    setSidebarMode(true);
    chatOpenRef.current = true;
    openChat();
    restoreChatRef.current?.();
    if (sendingRef.current || isTypingRef.current) return false;
    sendingRef.current = true;
    const request = ++editRequestRef.current;
    const isCurrent = () => chatOpenRef.current && taskInViewRef.current === taskId && request === editRequestRef.current;
    try {
      if (!(await waitForSession()) || !isCurrent() || !startNewSessionRef.current) return false;
      const session = await startNewSessionRef.current();
      if (!session || !isCurrent()) return false;
      setEditTaskId(null);
      window.dispatchEvent(new window.CustomEvent("ht-ticket-chat-resume", {
        cancelable: true, detail: { sessionId: session.id },
      }));
      const deadline = Date.now() + 5000;
      while (currentSessionRef.current?.id !== session.id && Date.now() < deadline && isCurrent()) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!isCurrent() || currentSessionRef.current?.id !== session.id || isTypingRef.current) return false;
      restoreChatRef.current?.();
      if (commentSlashSidebar) {
        const message = commentText.trim() ? `${prompt.trim()}\n\n${commentText}` : prompt.trim();
        return (await handleSendMessageRef.current?.(message)) ?? false;
      }
      return await handleSendMessageRef.current?.(`${prompt.trim()}\n\n${commentText}`) ?? false;
    } finally {
      sendingRef.current = false;
    }
  };

  return { copyCommentToAiChat, summarizeComment, summarizeTicket, editTicketWithAi, runCommentSkill };
}
