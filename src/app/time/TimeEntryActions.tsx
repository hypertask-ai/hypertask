import { type ChangeEvent, type ComponentProps, type KeyboardEvent, useState } from "react";
import { entryDraft, type EntryDraft, handleEntryKey } from "@/utils/time/timeCompHelpers";
import type { TimeEntryRowProps } from "./timeReportHelpers";

type TimeEntryActionsProps = Pick<
  TimeEntryRowProps,
  "entry" | "currentUserId" | "onPause" | "onResume" | "onStop" | "isPausing" | "isResuming" | "isStopping"
> & {
  seconds: number;
  isSaving: boolean;
  isDeleting: boolean;
  onSave: (draft: EntryDraft) => Promise<boolean>;
  onRemove: () => Promise<void>;
};

const editInputClassName =
  "border-x-0 border-t-0 border-b border-border bg-transparent px-1.5 py-0.5 text-white-black outline-none";
const durationInputProps = {
  type: "number",
  inputMode: "numeric",
  min: "0",
  step: "1",
  className: `w-16 ${editInputClassName}`,
} as const;

export function TextButton(props: Omit<ComponentProps<"button">, "type" | "className">) {
  return <button type="button" className="text-text-light-gray hover:text-white-black" {...props} />;
}

export function TimeEntryActions({
  entry,
  seconds,
  currentUserId,
  isSaving,
  isDeleting,
  onSave,
  onRemove,
  onPause,
  onResume,
  onStop,
  isPausing,
  isResuming,
  isStopping,
}: TimeEntryActionsProps) {
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const isOwnEntry = currentUserId === entry.userId;

  if (draft) {
    const cancel = () => setDraft(null);
    const save = async () => {
      if (await onSave(draft)) cancel();
    };
    const field = (name: keyof EntryDraft) => ({
      value: draft[name],
      onChange: (event: ChangeEvent<HTMLInputElement>) =>
        setDraft({ ...draft, [name]: event.target.value }),
      onKeyDown: (event: KeyboardEvent) => handleEntryKey(event.key, save, cancel),
    });
    return (
      <div className="flex items-center gap-2">
        <input
          autoFocus
          aria-label="Hours for time entry"
          placeholder="Hours"
          {...durationInputProps}
          {...field("hours")}
        />
        <input
          aria-label="Minutes for time entry"
          placeholder="Minutes"
          max="59"
          {...durationInputProps}
          {...field("minutes")}
        />
        <input
          aria-label="Date for time entry"
          type="date"
          onClick={(event) => event.currentTarget.showPicker?.()}
          className={`w-32 ${editInputClassName} dark:[&::-webkit-calendar-picker-indicator]:invert`}
          {...field("date")}
        />
        <TextButton
          disabled={isSaving}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void save()}
        >
          Save
        </TextButton>
        <TextButton onClick={cancel}>Cancel</TextButton>
      </div>
    );
  }

  if (!isOwnEntry && !entry.canManage) return null;

  return (
    <div className="flex items-center gap-3">
      {!entry.endedAt && isOwnEntry && (
        <>
          <TextButton
            disabled={entry.pausedAt ? isResuming : isPausing}
            onClick={() => void (entry.pausedAt ? onResume(entry.taskId) : onPause(entry.taskId))}
          >
            {entry.pausedAt ? "Resume" : "Pause"}
          </TextButton>
          <TextButton disabled={isStopping} onClick={() => void onStop(entry.taskId)}>
            Stop
          </TextButton>
        </>
      )}
      {entry.endedAt && (
        <TextButton onClick={() => setDraft(entryDraft(entry.startedAt, seconds))}>Edit</TextButton>
      )}
      <TextButton disabled={isDeleting} onClick={() => void onRemove()}>
        Delete
      </TextButton>
    </div>
  );
}
