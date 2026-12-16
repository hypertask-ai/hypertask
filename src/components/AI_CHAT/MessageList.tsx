import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { HTPR_8032_PHONE_CHAT_FULLSCREEN_FLAG } from "@/lib/flags/definitions/htpr-8032-phone-chat-fullscreen";
import { HTPR_8043_ANSWER_BUTTONS_FLAG } from "@/lib/flags/definitions/htpr-8043-answer-buttons";
import { extractQuestionAnswerChoices } from "@/lib/ai/questionAnswerChoices";
import { signalAiChip } from "@/lib/ai/chipEvents";
import { composeIntroTaskId } from "@/lib/ai/composeIntroTaskId";
import { MessageItem } from "./MessageItem";
import { TypingIndicator } from "./TypingIndicator";
import { useAiChatContext } from "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context";
import { useQuery } from "@tanstack/react-query";
import { useRecoilValue, useSetRecoilState } from "@/lib/state";
import { composeTaskOriginalNoteAtom, composeTaskQuestionsTaskIdAtom, composeTaskSkillFollowupAtom, inViewObjectAtom } from "@/store";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7978_AI_CHIP_EVENTS_FLAG, HTPR_7979_ACTION_CHIPS_FLAG } from "@/lib/flags/keys";

import { readChatNavigationState, writeChatNavigationState } from "@/lib/aiChat/chatNavigationState";

interface MessageListProps { sidebarKey?: string; active?: boolean; hidden?: boolean }

const isSavedOrLocalComposeIntro = (content: string) => / from your note\. Want me to refine it\?/.test(content);

export const MessageList: React.FC<MessageListProps> = ({ sidebarKey, active = true, hidden = false }) => {
  const scrollPositions = useRef(new Map<string, { top: number; away: boolean }>());
  const messagesContentRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const {
    navigationKey,
    handleMessageListScroll,
    registerMessageListRef,
    scrollMessagesToBottom,
    copyResponse,
    createTaskFromResponse,
    retryStream,
    editMessage,
    currentSession,
    isTyping,
    handleSendMessage,
  } = useAiChatContext();
  const navigationScrollKey = navigationKey && currentSession?.id ? `${navigationKey}.${currentSession.id}` : null;
  const scrollKey = navigationScrollKey ?? sidebarKey ?? currentSession?.id ?? "";
  const messages = currentSession?.messages ?? [];
  const lastMessage = messages[messages.length - 1];
  const [answeredMessageId, setAnsweredMessageId] = useState<string | null>(null);
  const phoneChatFullscreen = useFlag(HTPR_8032_PHONE_CHAT_FULLSCREEN_FLAG);
  const answerButtonsEnabled = useFlag(HTPR_8043_ANSWER_BUTTONS_FLAG);
  const isMbl = useContext(MobileViewContext);
  const actionChipsEnabled = useFlag(HTPR_7979_ACTION_CHIPS_FLAG);
  const originalNoteState = useRecoilValue(composeTaskOriginalNoteAtom);
  const lastMessageLooksLikeIntro = lastMessage?.role === "assistant" && isSavedOrLocalComposeIntro(lastMessage.content ?? "");
  let introTaskId = composeIntroTaskId(lastMessage?.id);
  if (actionChipsEnabled && introTaskId === undefined && lastMessageLooksLikeIntro) introTaskId = originalNoteState?.taskId;
  const viewedTaskId = useRecoilValue(inViewObjectAtom)?.taskId;
  let newTicketId = currentSession?.taskId;
  const introIsViewedTicket = introTaskId !== undefined && introTaskId === viewedTaskId;
  if (actionChipsEnabled && introTaskId !== undefined && (!newTicketId || introIsViewedTicket)) newTicketId = introTaskId;
  const lastMessageIsIntro = actionChipsEnabled && introTaskId !== undefined;
  const sessionIsAnotherTicket = (Boolean(viewedTaskId)) && viewedTaskId !== newTicketId;
  const chipEventsEnabled = useFlag(HTPR_7978_AI_CHIP_EVENTS_FLAG);
  let chipSignal: typeof signalAiChip | undefined;
  if (chipEventsEnabled) chipSignal = signalAiChip;
  const latestAssistantMessage = lastMessage?.role === "assistant" && lastMessage.isDelivered && !isTyping && lastMessage.id !== answeredMessageId ? lastMessage : null;
  const latestAssistantMessageId = latestAssistantMessage?.id ?? "";
  let answerChoices: string[] = [];
  if (answerButtonsEnabled && latestAssistantMessage) answerChoices = extractQuestionAnswerChoices(latestAssistantMessage.content ?? "", !latestAssistantMessage.isDelivered || isTyping);
  const answerChoicesKey = answerChoices.join("\n");
  const pendingFollowupState = useRecoilValue(composeTaskSkillFollowupAtom);
  let pendingFollowup: typeof pendingFollowupState = null;
  pendingFollowup = pendingFollowupState;
  const waitingForSkillFollowup = Boolean(pendingFollowup) &&
    pendingFollowup?.taskId === (viewedTaskId ?? newTicketId);
  const showTicketQuestions = !waitingForSkillFollowup && Boolean(newTicketId) && !sessionIsAnotherTicket && (messages.length === 1 || lastMessageIsIntro) &&
    lastMessageLooksLikeIntro;
  let originalNote: string | undefined;
  if (actionChipsEnabled && originalNoteState?.taskId === newTicketId) originalNote = originalNoteState?.note;
  const ticketQuestions = useQuery({
    queryKey: ["task-questions", "new-ticket", newTicketId],
    queryFn: async (): Promise<{ questions: string[]; chipType?: "action-chip" }> => {
      const response = await fetch("/api/ai/task-questions", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: newTicketId, kind: "new-ticket", ...(originalNote ? { originalNote } : {}) }),
      });
      if (!response.ok) throw new Error("Failed to load new ticket questions");
      const body: { questions: string[]; chipType?: "action-chip" } = await response.json();
      if (actionChipsEnabled) body.chipType = "action-chip";
      return body;
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled: showTicketQuestions,
  });
  const questionsTaskId = useRecoilValue(composeTaskQuestionsTaskIdAtom);
  const setQuestionsTaskId = useSetRecoilState(composeTaskQuestionsTaskIdAtom);
  useEffect(() => {
    if (showTicketQuestions && newTicketId === questionsTaskId) setQuestionsTaskId(null);
  }, [showTicketQuestions, newTicketId, questionsTaskId, setQuestionsTaskId]);
  const newTicketQuestions = ticketQuestions.data?.questions?.filter(Boolean) ?? [];
  const chipType = ticketQuestions.data?.chipType ?? "generated-question";
  const newTicketQuestionsKey = showTicketQuestions ? JSON.stringify(newTicketQuestions) : "";
  useEffect(() => {
    if (!chipSignal || !active || hidden || !showTicketQuestions || newTicketQuestions.length === 0) return;
    chipSignal({ kind: "shown", surface: "new-ticket-questions", chipType, chips: newTicketQuestions, taskId: newTicketId ?? null });
    return () => chipSignal({ kind: "dismiss", surface: "new-ticket-questions" });
  }, [chipSignal, active, hidden, showTicketQuestions, newTicketId, newTicketQuestionsKey, chipType]);
  useEffect(() => {
    if (!chipSignal || !active || hidden || !latestAssistantMessageId || !answerChoicesKey) return;
    chipSignal({ kind: "shown", surface: "answer-choices", chipType: "answer-choice", chips: answerChoices, taskId: newTicketId ?? null });
    return () => chipSignal({ kind: "dismiss", surface: "answer-choices" });
  }, [chipSignal, active, hidden, latestAssistantMessageId, answerChoicesKey, newTicketId]);

  useLayoutEffect(() => {
    registerMessageListRef(messageListRef.current);
    return () => registerMessageListRef(null);
  }, []);

  useLayoutEffect(() => {
    const element = messageListRef.current;
    const content = messagesContentRef.current;
    if (!active || hidden || !element || !content) return;

    const followMessages = () => {
      const persisted = readChatNavigationState(navigationScrollKey);
      const saved = scrollPositions.current.get(scrollKey) ??
        (persisted.scrollTop !== undefined ? { top: persisted.scrollTop, away: persisted.scrollAway } : undefined);
      if (saved?.away) element.scrollTop = saved.top;
      else scrollMessagesToBottom("auto");
      scrollPositions.current.set(scrollKey, { top: element.scrollTop, away: saved?.away ?? false });
      handleMessageListScroll(element);
    };
    followMessages();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followMessages);
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  });


  return (
    <div
      ref={messageListRef}
      hidden={hidden}
      onScroll={(event) => {
        if (!active || hidden) return;
        const element = event.currentTarget;
        const saved = scrollPositions.current.get(scrollKey);
        const nearBottom = element.scrollTop + element.clientHeight >= element.scrollHeight - 48;
        const movedUp = Boolean(saved && element.scrollTop < saved.top);
        scrollPositions.current.set(scrollKey, { top: element.scrollTop,
          away: !nearBottom && (movedUp || Boolean(saved?.away)) });
        writeChatNavigationState(navigationScrollKey, { scrollTop: element.scrollTop,
          scrollAway: !nearBottom && (movedUp || Boolean(saved?.away)) });
        handleMessageListScroll(element);
      }}
      className={phoneChatFullscreen && isMbl
        ? "flex-1 min-h-0 min-w-0 max-w-full overflow-x-hidden overflow-y-auto px-3 py-2 max-h-full scrollbar-thin hover:scrollbar-thumb-list-scroll-hover scrollbar-thumb-list-scroll scrollbar-track-kanban-column-scrollbar"
        : "flex-1 min-h-0 min-w-0 max-w-full overflow-x-hidden overflow-y-auto p-2 max-h-full scrollbar-thin hover:scrollbar-thumb-list-scroll-hover scrollbar-thumb-list-scroll scrollbar-track-kanban-column-scrollbar"}
    >
      <div ref={messagesContentRef} className={phoneChatFullscreen && isMbl ? "space-y-3" : "space-y-2"}>
        {messages.map((message) => (
          <MessageItem
            key={message.id}
            message={message}
            copyResponse={copyResponse}
            createTaskFromResponse={createTaskFromResponse}
            retryStream={retryStream}
            editMessage={editMessage}
          />
        ))}
        {answerButtonsEnabled && latestAssistantMessage && answerChoices.length > 0 && (
          <div className="flex flex-col gap-2 px-2" data-answer-choices>
            {answerChoices.map((choice, index) => (
              <button
                key={`${index}-${choice}`}
                type="button"
                className="bg-kanban-active-cardbg hover:bg-hover-active rounded-[4px] p-2 text-meta text-left w-full"
                onClick={() => {
                  chipSignal?.({ kind: "clicked", text: choice, index, chipType: "answer-choice" });
                  setAnsweredMessageId(latestAssistantMessage.id);
                  const restore = () => setAnsweredMessageId((id) => (id === latestAssistantMessage.id ? null : id));
                  const sent: boolean | Promise<boolean> = handleSendMessage(choice);
                  if (sent === false) restore();
                  else void Promise.resolve(sent).then((accepted) => { if (accepted === false) restore(); }, restore);
                }}
              >
                {choice}
              </button>
            ))}
          </div>
        )}
        {(waitingForSkillFollowup || (showTicketQuestions && ticketQuestions.isLoading)) && (
          <div className="flex justify-start px-2 py-1">
            <TypingIndicator />
          </div>
        )}
        {showTicketQuestions && newTicketQuestions.length > 0 && (
          <div className="flex flex-col gap-2 px-2">
            <p className="px-2 text-micro text-text-light-gray">Questions and ideas for this ticket</p>
            {newTicketQuestions.map((question, index) => (
              <button
                key={question}
                data-compose-question
                className="bg-kanban-active-cardbg hover:bg-hover-active rounded p-2 text-meta text-left w-full"
                onClick={() => {
                  chipSignal?.({ kind: "clicked", text: question, index, chipType });
                  handleSendMessage(question);
                }}
              >
                {question}
              </button>
            ))}
          </div>
        )}
        {isTyping && lastMessage?.role !== "assistant" && (
          <div className="flex justify-start px-2 py-1">
            <TypingIndicator />
          </div>
        )}
        <div />
      </div>
    </div>
  );
};
