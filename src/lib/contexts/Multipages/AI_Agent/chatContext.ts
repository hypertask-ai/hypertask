"use client";
import { createContext, useContext } from "react";
import type { ChatContextType } from "./AI_Agent_Chat_Context";

export const ChatContext = createContext<ChatContextType | undefined>(undefined);

export const useAiChatContext = (): ChatContextType => {
  const context = useContext(ChatContext);
  if (context === undefined) {
    throw new Error("useAiChatContext must be used within a ChatProvider");
  }
  return context;
};

export const useOptionalAiChatContext = (): ChatContextType | undefined =>
  useContext(ChatContext);

const STANDALONE_COMPOSER_CONTEXT: Pick<
  ChatContextType,
  "contextList" | "queuedMessages" | "fileItems"
> = { contextList: [], queuedMessages: [], fileItems: [] };

export const useComposerChatContext = (standalone: boolean): ChatContextType => {
  const context = useContext(ChatContext);
  if (context === undefined && !standalone) {
    throw new Error("useAiChatContext must be used within a ChatProvider");
  }
  return context ?? (STANDALONE_COMPOSER_CONTEXT as ChatContextType);
};
