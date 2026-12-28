import type { KeyboardEvent, RefObject } from "react";
import type { IAITaskWriterContainerProps, ITaskWriterAttachment, ITaskWriterProperties, TAiMode } from "@/models/AI_Task_writer_model";
import type { MobileVisualViewportState } from "@/hooks/General/useMobileVisualViewport";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { extractTaskProperties, extractTitleAndDescription, type IExtractedTaskProperties } from "@/utils/aiWriterUtils";
import { recordBoardMemorySignal, shouldLearnBoardMemoryFromAiMode } from "@/lib/ai/boardMemoryClient";
import type { ProjectId } from "@/lib/ids";
import { sanitizeAiHtml } from "@/utils/helperFunctions/sanitizeHtml";

export type AITaskWriterContainerProps = IAITaskWriterContainerProps & {
  autoTrigger?: boolean;
  initialPrompt?: string;
  projectLabels?: import("@/models/model").ILabel[];
  projectSections?: { id?: number; section_title?: string }[];
  projectAssignees?: (
    | import("@/models/model").IUser
    | import("@/models/model").IAgent
  )[];
};

export type AIOptionPrompt =
  | string
  | "Accept"
  | "AcceptDescOnly"
  | "AcceptDescTitle"
  | "AcceptAll";

export function getMobilePromptMaxHeight(
  isMobile: boolean,
  writerViewport: MobileVisualViewportState | null,
) {
  return isMobile && writerViewport
    ? Math.max(
        96,
        Math.min(240, Math.floor(writerViewport.visibleHeight * 0.32)),
      )
    : undefined;
}

export function getMobileWriterPlaceholder(
  isMobileCreateFlow: boolean,
  mobileCreateTask: IAITaskWriterContainerProps["mobileCreateTask"],
) {
  let mobileWriterPlaceholder: string | undefined;
  if (isMobileCreateFlow) {
    mobileWriterPlaceholder = mobileCreateTask?.formSummary
      ? "Say what is missing, or just hit the mic…"
      : "Tap to type, or hit the mic and just talk…";
  }
  return mobileWriterPlaceholder;
}

type MobileWriterPromptRefs = { prompt: RefObject<HTMLTextAreaElement | null>; canFocus: RefObject<boolean>; hasFocused: RefObject<boolean> };

function focusPromptAtEnd(prompt: HTMLTextAreaElement) {
  prompt.focus({ preventScroll: true });
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
}

export function focusMobileWriterPromptOnReveal({ prompt, hasFocused, autoTrigger, initialPrompt, userPrompt, isLoading, currentDisplayResponse, isMobile }: MobileWriterPromptRefs & { autoTrigger: boolean; initialPrompt: string; userPrompt: string; isLoading: boolean; currentDisplayResponse: string; isMobile: boolean }) {
  const isWaitingForSeededPrompt = !autoTrigger && Boolean(initialPrompt) && !userPrompt;
  if (!isMobile || isLoading || currentDisplayResponse || isWaitingForSeededPrompt || hasFocused.current) return;
  const element = prompt.current;
  if (!element) return;
  focusPromptAtEnd(element);
  const focusFrame = window.requestAnimationFrame(() => {
    if (!element.isConnected) return;
    focusPromptAtEnd(element);
    hasFocused.current = true;
  });
  return () => window.cancelAnimationFrame(focusFrame);
}

type WriterCreateResultRun = { appliedCreateResponseRef: RefObject<string>; isMobileCreateFlow: boolean; isLoading: boolean; hasError: boolean; currentDisplayResponse: string; currentResponseItem: { id: string; attachments?: ITaskWriterAttachment[] } | null; projectId: number | null; clearHistory: () => void };

export function applyWriterCreateTaskResult(props: AITaskWriterContainerProps, run: WriterCreateResultRun) {
  const { appliedCreateResponseRef, currentResponseItem, currentDisplayResponse, clearHistory } = run;
  if (!run.isMobileCreateFlow || !props.applyCreateTaskResult || run.isLoading || run.hasError || !currentDisplayResponse) return;
  if (!currentResponseItem || appliedCreateResponseRef.current === currentResponseItem.id) return;
  appliedCreateResponseRef.current = currentResponseItem.id;
  const result = extractTaskProperties(currentDisplayResponse, props.projectLabels, props.projectSections, props.projectAssignees);
  void props.applyCreateTaskResult(result, currentResponseItem.attachments, run.projectId ?? undefined).then((handled) => {
    if (handled) clearHistory();
  });
}

type WriterHandlerRun = { currentDisplayResponse: string; getAttachments: () => ITaskWriterAttachment[] | undefined; clearHistory: () => void; setShowConfirmationModal: (open: boolean) => void };

export function buildWriterActionHandlers(props: AITaskWriterContainerProps, run: WriterHandlerRun) {
  const setOpen = run.setShowConfirmationModal;
  const leave = () => setTimeout(props.EscapeHandler, 0);
  const handleEscape = () => {
    if (props.presentation !== "description-suggestion" && run.currentDisplayResponse.length > 0) setOpen(true);
    else leave();
  };
  const handleAccept = () => {
    const content = props.presentation === "description-suggestion" ? sanitizeAiHtml(extractTitleAndDescription(run.currentDisplayResponse).description) : run.currentDisplayResponse;
    props.AISaveHandler(content, run.getAttachments());
    run.clearHistory();
    leave();
  };
  return { handleEscape, handleAccept, onConfirmDiscard: () => { setOpen(false); leave(); }, onCancelDiscard: () => setOpen(false) };
}

type WriterOptionRun = { response: string; attachments: ITaskWriterAttachment[] | undefined; clearHistory: () => void; originalPrompt: string; aiMode: TAiMode; projectId: number | null; sendRequest: (prompt: string, loadingText: string) => Promise<void> };

function propertiesFromResult({ priority, estimate, tags, status, assignees, dueDate, startDate }: IExtractedTaskProperties): ITaskWriterProperties {
  return { priority, estimate, tags, status, assignees, dueDate, startDate };
}

export async function runWriterOptionAction(props: AITaskWriterContainerProps, run: WriterOptionRun, optionPrompt: AIOptionPrompt, loadingText: string) {
  const { response, attachments, clearHistory, originalPrompt } = run;
  const save = props.AISaveHandler;
  const extract = () => extractTitleAndDescription(response);
  if (optionPrompt === "Accept") save(response, attachments);
  else if (optionPrompt === "AcceptDescOnly") save(extract().description, attachments);
  else if (optionPrompt === "AcceptDescTitle") {
    const { title, description } = extract();
    save(description, attachments);
    props.returnTitleAndDescription?.(title ?? "", description, undefined, originalPrompt);
  } else if (optionPrompt === "AcceptAll") {
    const result = extractTaskProperties(response, props.projectLabels, props.projectSections, props.projectAssignees);
    save(result.description, attachments);
    props.returnTitleAndDescription?.(result.title ?? "", result.description, propertiesFromResult(result), originalPrompt);
  } else {
    if (shouldLearnBoardMemoryFromAiMode(run.aiMode)) void recordBoardMemorySignal(run.projectId as ProjectId | null, { type: "task_writer_correction", originalText: response, correctionText: optionPrompt });
    await run.sendRequest(`${optionPrompt}\n${response}`, loadingText);
    return;
  }
  clearHistory();
}

type WriterKeydownState = { isApple: boolean; isLoading: boolean; currentDisplayResponse: string; isRecording: boolean; isByokBlocked: boolean; showConfirmationModal: boolean; send: () => void };

export function runWriterKeydown(event: KeyboardEvent, state: WriterKeydownState) {
  const cmdControl = state.isApple ? event.metaKey : event.ctrlKey;
  if (state.isLoading || state.currentDisplayResponse || state.isRecording) return;
  if ((event.shiftKey && cmdControl && event.keyCode === KeyCodes.D) || (event.altKey && event.keyCode === KeyCodes.V)) {
    event.preventDefault();
    document.getElementById("ai-writer-audio-button")?.click();
  }
  if (event.shiftKey && cmdControl && event.keyCode === KeyCodes.F) {
    event.preventDefault();
    document.getElementById("ai-writer-audio-button-improve")?.click();
  }
  if (event.shiftKey || event.keyCode !== KeyCodes.ENTER || state.showConfirmationModal) return;
  event.preventDefault();
  if (!state.isByokBlocked) state.send();
}
