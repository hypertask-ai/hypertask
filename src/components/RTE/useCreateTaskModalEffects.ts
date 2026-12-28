import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { Editor } from "@tiptap/react";
import { useGetAllProjectLabels } from "@/hooks/MultiPages/useGetAllProjectLabels";
import { useGetAllMembersForAssign } from "@/hooks/MultiPages/useGetMembersForAssignees";
import { TIPTAPUPDATECREATETASK } from "@/lib/constants/constants";
import { discardUnboundCreateTaskUploads } from "@/lib/createTaskAttachmentUploads";
import { listAssignableMembers } from "@/lib/createTaskWriterDraft";
import type { IForm } from "@/models/CreateTaskModalModels/model";
import type { IProject } from "@/models/model";
import { getActiveColumnsViewFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";

export function useOpeningSectionId(formValues: IForm) {
  const openingSectionIdRef = useRef<number | undefined>(
    formValues.status?.sectionId,
  );
  const openingProjectIdRef = useRef<number | undefined>(
    formValues.currentProject?.id,
  );
  useEffect(() => {
    if (openingProjectIdRef.current !== formValues.currentProject?.id) {
      openingProjectIdRef.current = formValues.currentProject?.id;
      openingSectionIdRef.current = formValues.status?.sectionId;
      return;
    }
    if (
      openingSectionIdRef.current === undefined &&
      formValues.status?.sectionId !== undefined
    ) {
      openingSectionIdRef.current = formValues.status.sectionId;
    }
  }, [formValues.currentProject?.id, formValues.status?.sectionId]);
  return openingSectionIdRef;
}

export function usePopoverMinHeight(
  popoverId: string,
  wrapperId: string,
  isOpen: boolean,
) {
  useEffect(() => {
    const popover = document.getElementById(popoverId);
    const targetDiv = document.getElementById(wrapperId);
    const calculatePopoverPosition = (
      targetDiv: HTMLElement,
      popover: HTMLElement
    ) => {
      const popoverHeight = popover.offsetHeight;
      console.log("Size ===> new min height", popoverHeight + 30);
      targetDiv.style.minHeight = `${popoverHeight + 30}px`;
    };

    const resizeObserver = new ResizeObserver(() => {
      console.log("Size ==> is changing");
      if (!popover) return;

      if (targetDiv) {
        calculatePopoverPosition(targetDiv, popover);
      }
    });

    if (popover) resizeObserver.observe(popover);
    else {
      targetDiv!.style.minHeight = "unset";
    }

    return () => {
      resizeObserver.disconnect();
    };
  }, [isOpen]);
}

export function useCreateTaskAttachmentsRef(attachments: IForm["attachments"]) {
  const attachmentsRef = useRef(attachments);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(
    () => () => {
      discardUnboundCreateTaskUploads(attachmentsRef.current);
    },
    [],
  );
  return attachmentsRef;
}

export function useCreateTaskBoardOptions(project: IProject | undefined) {
  const projectId = project?.id;
  const { data: projectLabels } = useGetAllProjectLabels(projectId);
  const { data: membersAndOwner } = useGetAllMembersForAssign(
    ["create-task-writer-assignees", projectId],
    projectId ?? 0,
  );
  const projectAssignees = useMemo(() => listAssignableMembers(membersAndOwner), [membersAndOwner]);
  const projectSections = useMemo(() => getActiveColumnsViewFromProject(project) ?? [], [project]);
  return { projectLabels, projectSections, projectAssignees };
}

export function useDescriptionUpdateEvent(editor: Editor | null, onUpdate: () => void) {
  useLayoutEffect(() => {
    const handleEventTrigger = () => onUpdate();

    window.addEventListener(TIPTAPUPDATECREATETASK, handleEventTrigger);
    return () => window.removeEventListener(TIPTAPUPDATECREATETASK, handleEventTrigger);
  }, [editor]);
}

export function useEditorRecordingLock(editor: Editor | null, isRecording: boolean) {
  useEffect(() => {
    editor?.setEditable(!isRecording);
  }, [editor, isRecording]);
}
