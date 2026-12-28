import Link from "next/link";
import { useDeleteTimeEntry, useUpdateTimeEntry } from "@/hooks/Task Detail/useTimeTracking";
import { notifyError } from "@/lib/errors/userError";
import { formatElapsed, hoursMinutesToMinutes } from "@/lib/timeDuration";
import { type EntryDraft, entryEndLabel } from "@/utils/time/timeCompHelpers";
import { TimeEntryActions } from "./TimeEntryActions";
import {
  changedEntryDate,
  entrySeconds,
  isValidEntryMinutes,
  ticketLabel,
  type TimeEntryRowProps,
  timeFormatter,
} from "./timeReportHelpers";

export function TimeEntryRow({
  entry,
  now,
  currentUserId,
  hideTask,
  hideUser,
  selected,
  onSelect,
  onOpenTimeLog,
  ...timerControls
}: TimeEntryRowProps) {
  const updateEntry = useUpdateTimeEntry(entry.taskId);
  const deleteEntry = useDeleteTimeEntry(entry.taskId);
  const seconds = entrySeconds(entry, now);

  const save = async (draft: EntryDraft) => {
    const minutes = hoursMinutesToMinutes(draft.hours, draft.minutes);
    if (!draft.date) {
      notifyError(new Error("Pick a date"), { action: "validate-time-entry-date", fallback: "Pick a date", bucket: "user" });
      return false;
    }
    if (!isValidEntryMinutes(minutes)) {
      notifyError(new Error("Enter a duration from 1 minute to 24 hours"), { action: "validate-time-entry-duration", fallback: "Enter a duration from 1 minute to 24 hours", bucket: "user" });
      return false;
    }

    try {
      await updateEntry.mutateAsync({
        entryId: entry.id,
        minutes,
        ...changedEntryDate(entry.startedAt, draft.date),
      });
      return true;
    } catch (error) {
      notifyError(error, { action: "edit-time-entry", fallback: "Unable to edit time entry" });
      return false;
    }
  };

  const remove = async () => {
    try {
      await deleteEntry.mutateAsync(entry.id);
    } catch (error) {
      notifyError(error, { action: "delete-time-entry", fallback: "Unable to delete time entry" });
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3 text-[14px]">
      <input
        type="checkbox"
        aria-label={`Select time entry by ${entry.userName}`}
        checked={selected}
        onChange={(event) => onSelect(entry.id, event.target.checked)}
        className="h-4 w-4 shrink-0 accent-hypertasks-purple"
      />
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`Open time log for ${ticketLabel(entry)}`}
        className={`w-20 shrink-0 text-left tabular-nums hover:text-text-light-gray ${
          entry.endedAt ? "" : "text-hypertasks-green"
        }`}
        onClick={() => onOpenTimeLog(entry)}
      >
        {formatElapsed(seconds)}
      </button>
      {!hideTask && (
        <Link
          href={`/detail/project-${entry.task.projectId}/${entry.task.uniqueIndex}`}
          className="min-w-[12rem] flex-1 truncate font-medium hover:text-text-light-gray"
        >
          {ticketLabel(entry)} {entry.task.title}
        </Link>
      )}
      {!hideUser && (
        <span className="min-w-28 truncate text-text-light-gray">{entry.userName}</span>
      )}
      <span className="shrink-0 tabular-nums text-text-light-gray">
        {timeFormatter.format(new Date(entry.startedAt))} – {entryEndLabel(entry)}
      </span>
      <TimeEntryActions
        entry={entry}
        seconds={seconds}
        currentUserId={currentUserId}
        isSaving={updateEntry.isPending}
        isDeleting={deleteEntry.isPending}
        onSave={save}
        onRemove={remove}
        {...timerControls}
      />
    </div>
  );
}
