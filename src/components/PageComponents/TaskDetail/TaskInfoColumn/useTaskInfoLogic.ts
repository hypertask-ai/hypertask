import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRecoilState } from "@/lib/state";
import { showCommandsAtom } from "@/store";
import { CommandMode } from "@/models/enums";
import { notifyError } from "@/lib/errors/userError";
import { formatWaitingOnAge } from "@/lib/waitingOn";
import type { ISection, ITaskPullRequest } from "@/models/model";
import { ADD_FIELD_EVENT, customFieldIdFromOptionKey, revealAfterEditEnds, type AddFieldEventDetail, type AddFieldOption, type CustomFieldValueEdits } from "@/lib/taskDetail/rightColumnFields";
import { clearWaitingOnPersonRequest, isWaitingOnOverdue, resolveWaitingOnUser, saveCustomFieldValueRequest, type ITaskInfoContainer } from "./taskInfoHelpers";

export function useCustomFieldSelections({ taskId, openers }: { taskId: number; openers: Partial<Record<string, () => void>> }) {
  const [, setShowCommands] = useRecoilState(showCommandsAtom);
  const [revealed, setRevealed] = useState<{ taskId: number; fieldId: string } | null>(null);
  const [editsForTask, setEditsForTask] = useState<{ taskId: number; edits: CustomFieldValueEdits }>({ taskId, edits: {} });
  const openersRef = useRef(openers);
  openersRef.current = openers;
  useEffect(() => {
    const onAddField = (event: Event) => {
      const { taskId: eventTaskId, key } = (event as CustomEvent<AddFieldEventDetail>).detail;
      if (eventTaskId !== taskId) return;
      const fieldId = customFieldIdFromOptionKey(key);
      if (fieldId !== null) setRevealed({ taskId, fieldId });
      else openersRef.current[key]?.();
    };
    window.addEventListener(ADD_FIELD_EVENT, onAddField);
    return () => window.removeEventListener(ADD_FIELD_EVENT, onAddField);
  }, [taskId]);
  return {
    revealedFieldId: revealed?.taskId === taskId ? revealed.fieldId : null,
    customEdits: editsForTask.taskId === taskId ? editsForTask.edits : {},
    recordCustomValue: (fieldId: number | string, value: string) =>
      setEditsForTask((previous) => ({ taskId, edits: { ...(previous.taskId === taskId ? previous.edits : {}), [String(fieldId)]: value } })),
    openAddField: (options: AddFieldOption[]) =>
      setShowCommands({ show: true, mode: CommandMode.Command, scope: "add-field", payload: { taskId, options } }),
    onEditEnded: (fieldId: number | string, savedValue: string) => setRevealed((previous) => revealAfterEditEnds(previous, fieldId, savedValue)),
  };
}

export function useWaitingOnRail({ taskId, waitingOnUserId, sentWaitingOnUser, waitingOnSetAt, taskPullRequests, membersAndOwner, now, updateWaitingOn }: {
  taskId: number;
  waitingOnUserId: number | null | undefined;
  sentWaitingOnUser: Parameters<typeof resolveWaitingOnUser>[2];
  waitingOnSetAt: string | null | undefined;
  taskPullRequests: ITaskPullRequest[] | null | undefined;
  membersAndOwner: Parameters<typeof resolveWaitingOnUser>[0];
  now: number;
  updateWaitingOn: ITaskInfoContainer["updateWaitingOn"];
}) {
  const queryClient = useQueryClient();
  const [, setShowCommands] = useRecoilState(showCommandsAtom);
  const [pullRequests, setPullRequests] = useState<ITaskPullRequest[]>(taskPullRequests ?? []);
  const waitingOnUser = useMemo(() => resolveWaitingOnUser(membersAndOwner, waitingOnUserId, sentWaitingOnUser), [waitingOnUserId, membersAndOwner, sentWaitingOnUser]);
  useEffect(() => {
    setPullRequests(taskPullRequests ?? []);
  }, [taskId, taskPullRequests]);
  const clearWaitingOn = async (event: MouseEvent) => {
    event.stopPropagation();
    try {
      const response = await clearWaitingOnPersonRequest({ taskId });
      updateWaitingOn(response.data);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["task-", taskId] }), queryClient.invalidateQueries({ queryKey: ["inbox"] })]);
    } catch (error) {
      notifyError(error, { action: "clear-blocked-by-person", fallback: "Unable to clear blocked by person" });
    }
  };
  return {
    waitingOnUser,
    waitingOnAge: formatWaitingOnAge(waitingOnSetAt, now),
    waitingOnIsOverdue: isWaitingOnOverdue(waitingOnSetAt, now),
    pullRequests,
    openWaitingOnPicker: () => setShowCommands({ show: true, mode: CommandMode.OpenBlockedByModal }),
    clearWaitingOn,
  };
}

export function useCustomFieldRowState({ field, initialValue, taskId, openInEditMode, onSaved, onEditEnded }: {
  field: { id: number; name: string };
  initialValue: string;
  taskId: number;
  openInEditMode: boolean;
  onSaved?: (fieldId: number | string, value: string) => void;
  onEditEnded?: (fieldId: number | string, savedValue: string) => void;
}) {
  const [savedValue, setSavedValue] = useState(initialValue);
  const [editing, setEditing] = useState(openInEditMode);
  const [inputValue, setInputValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  useEffect(() => {
    if (openInEditMode) inputRef.current?.focus();
  }, [openInEditMode]);
  async function save(val: string) {
    setEditing(false);
    if (val === savedValue) {
      onEditEnded?.(field.id, savedValue);
      return;
    }
    setSavedValue(val);
    try {
      await saveCustomFieldValueRequest({ fieldId: field.id, taskId, value: val });
      onSaved?.(field.id, val);
    } catch (err) {
      console.error("CustomField upsert error:", err);
      setSavedValue(savedValue);
      notifyError(err, { action: "save-custom-field-value", fallback: `Unable to save ${field.name}` });
      onEditEnded?.(field.id, savedValue);
    }
  }
  const startEditing = () => {
    setInputValue(savedValue);
    setEditing(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const cancelEdit = () => {
    setEditing(false);
    onEditEnded?.(field.id, savedValue);
  };
  return { savedValue, editing, inputValue, setInputValue, inputRef, startEditing, save, cancelEdit };
}

export function customFieldInputKeyDown(event: KeyboardEvent, value: string, onSave: (value: string) => void, onCancel: () => void) {
  if (event.key === "Enter") {
    event.preventDefault();
    onSave(value);
  }
  if (event.key === "Escape") {
    event.preventDefault();
    onCancel();
  }
}

export function nextSectionForTask(sections: ReadonlyArray<ISection> | null | undefined, sectionId: number | undefined): ISection | null {
  const index = sections?.findIndex((section) => section.id === sectionId) ?? -1;
  if (index < 0 || index >= (sections?.length ?? 0) - 1) return null;
  return sections?.[index + 1] ?? null;
}
