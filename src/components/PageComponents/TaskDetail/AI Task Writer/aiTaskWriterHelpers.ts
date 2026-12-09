import type { IAITaskWriterContainerProps } from "@/models/AI_Task_writer_model";
import type { MobileVisualViewportState } from "@/hooks/General/useMobileVisualViewport";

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
