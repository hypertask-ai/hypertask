import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent, RefObject } from "react";
import { DIV_ID_CONSTANTS } from "@/lib/configs/general.config";
import { buildTaskWriterPrompt } from "@/lib/ai/autoDescriptionSuggestion";
import type { ITaskWriterAttachment, TAiMode } from "@/models/AI_Task_writer_model";
import {
  applyWriterCreateTaskResult,
  runWriterKeydown,
  runWriterOptionAction,
  type AIOptionPrompt,
  type AITaskWriterContainerProps,
} from "./aiTaskWriterHelpers";

type WriterResponseItem = { id: string; attachments?: ITaskWriterAttachment[] } | null;

export type AITaskWriterActionsParams = {
  props: AITaskWriterContainerProps;
  aiMode: TAiMode; projectId: number | null; userPrompt: string; isLoading: boolean;
  isByokBlocked: boolean; isRecording: boolean; isUploadingAttachments: boolean;
  isApple: boolean; isMobile: boolean; isMobileCreateFlow: boolean; hasError: boolean;
  autoTrigger: boolean; initialPrompt: string; firstBrief: string | undefined;
  currentDisplayResponse: string; showConfirmationModal: boolean;
  handleEscape: () => void; sendInitialPrompt: (loadingMessage: string) => void;
  onClickHandler: () => void;
  sendAIRequest: (prompt: string, loadingText?: string) => Promise<void>;
  getCurrentResponseItem: () => WriterResponseItem;
  clearHistory: () => void;
  setUserPrompt: (updater: (previous: string) => string) => void;
  setIsInitializing: (value: boolean) => void;
  promptRef: RefObject<HTMLTextAreaElement | null>;
};

export function useAITaskWriterActions(params: AITaskWriterActionsParams) {
  const {
    props, aiMode, projectId, userPrompt, isLoading, isByokBlocked, isRecording,
    isUploadingAttachments, isApple, isMobile, isMobileCreateFlow, hasError,
    autoTrigger, initialPrompt, firstBrief, currentDisplayResponse,
    showConfirmationModal, handleEscape, sendInitialPrompt, onClickHandler,
    sendAIRequest, getCurrentResponseItem, clearHistory, setUserPrompt,
    setIsInitializing, promptRef,
  } = params;

  const hasAutoTriggered = useRef(false);
  const hasSeededPrompt = useRef(false);
  const appliedCreateResponseRef = useRef("");

  const regenerateDescriptionSuggestion = useCallback(() => {
    if (isUploadingAttachments) return;
    sendInitialPrompt("Drafting a description from your title...");
  }, [isUploadingAttachments, sendInitialPrompt]);

  useEffect(() => {
    if (autoTrigger || !initialPrompt || hasSeededPrompt.current) return;
    hasSeededPrompt.current = true;
    setUserPrompt((prev: string) => (prev.trim() ? prev : initialPrompt));
  }, [autoTrigger, initialPrompt, setUserPrompt]);

  useEffect(() => {
    if (autoTrigger && !hasAutoTriggered.current && initialPrompt) {
      hasAutoTriggered.current = true;
      setIsInitializing(false);
      sendInitialPrompt("Thinking...");
    }
  }, [autoTrigger, initialPrompt, sendInitialPrompt]);

  const handleAIOptionCallback = useCallback(
    async (optionPrompt: AIOptionPrompt, loadingTextParam = "") =>
      runWriterOptionAction(props, {
        response: currentDisplayResponse,
        attachments: getCurrentResponseItem()?.attachments,
        clearHistory,
        originalPrompt: firstBrief ?? userPrompt,
        aiMode,
        projectId,
        sendRequest: sendAIRequest,
      }, optionPrompt, loadingTextParam),
    [props, aiMode, currentDisplayResponse, getCurrentResponseItem, clearHistory,
      firstBrief, userPrompt, sendAIRequest, projectId],
  );

  useEffect(() => {
    applyWriterCreateTaskResult(props, {
      appliedCreateResponseRef, isMobileCreateFlow, isLoading, hasError,
      currentDisplayResponse, currentResponseItem: getCurrentResponseItem(),
      projectId, clearHistory,
    });
  }, [props, clearHistory, currentDisplayResponse, getCurrentResponseItem, hasError,
    isLoading, isMobileCreateFlow, projectId]);

  const handleInputKeydown = useCallback(
    (e: KeyboardEvent) => runWriterKeydown(e, {
      isApple, isLoading, currentDisplayResponse, isRecording, isByokBlocked,
      showConfirmationModal, send: onClickHandler,
    }),
    [isApple, isLoading, isByokBlocked, currentDisplayResponse, onClickHandler,
      isRecording, showConfirmationModal],
  );

  const handleMobileResend = useCallback(() => {
    if (isLoading || isByokBlocked || isUploadingAttachments || !userPrompt.trim()) return;
    const taskTitle = document.getElementById(DIV_ID_CONSTANTS.titleInputModal)?.innerHTML;
    sendAIRequest(buildTaskWriterPrompt(userPrompt, taskTitle), "Thinking...");
  }, [isLoading, isByokBlocked, isUploadingAttachments, userPrompt, sendAIRequest]);

  useEffect(() => {
    if (!isMobile) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !isRecording && !showConfirmationModal) {
        e.preventDefault();
        e.stopPropagation();
        handleEscape();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMobile, isRecording, showConfirmationModal, handleEscape]);

  return { regenerateDescriptionSuggestion, handleAIOptionCallback, handleInputKeydown, handleMobileResend };
}
