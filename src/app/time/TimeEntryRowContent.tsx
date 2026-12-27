"use client";

import { useState } from "react";
import Link from "next/link";
import { notifyError } from "@/lib/errors/userError";
import { type TimeReportEntry, useDeleteTimeEntry, useUpdateTimeEntry } from "@/hooks/Task Detail/useTimeTracking";
import { formatElapsed, hoursMinutesToMinutes } from "@/lib/timeDuration";
import { entrySeconds, localDayKey, ticketLabel, timeFormatter } from "./timeReportHelpers";

export interface TimeEntryRowContentProps {
  entry: TimeReportEntry;
  now: number;
  currentUserId: number | null;
  hideTask?: boolean;
  hideUser?: boolean;
  onPause: (taskId: number) => Promise<void>;
  onResume: (taskId: number) => Promise<void>;
  onStop: (taskId: number) => Promise<void>;
  isPausing: boolean;
  isResuming: boolean;
  isStopping: boolean;
  onOpenTimeLog: (entry: TimeReportEntry) => void;
}

export default function TimeEntryRowContent({
  entry,
  now,
  currentUserId,
  hideTask,
  hideUser,
  onPause,
  onResume,
  onStop,
  isPausing,
  isResuming,
  isStopping,
  onOpenTimeLog,
}: TimeEntryRowContentProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editDate, setEditDate] = useState("");
  const [editHours, setEditHours] = useState("");
  const [editMinutes, setEditMinutes] = useState("");
  const updateEntry = useUpdateTimeEntry(entry.taskId);
  const deleteEntry = useDeleteTimeEntry(entry.taskId);
  const isOwnEntry = currentUserId === entry.userId;
  const canManageEntry = isOwnEntry || entry.canManage;
  const seconds = entrySeconds(entry, now);

  const startEditing = () => {
    const minutes = Math.max(1, Math.round(seconds / 60));
    setEditDate(localDayKey(new Date(entry.startedAt)));
    setEditHours(String(Math.floor(minutes / 60)));
    setEditMinutes(String(minutes % 60));
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setEditDate("");
    setEditHours("");
    setEditMinutes("");
  };

  const save = async () => {
    const minutes = hoursMinutesToMinutes(editHours, editMinutes);
    if (!editDate) {
      notifyError(new Error("Pick a date"), { action: "validate-time-entry-date", fallback: "Pick a date", bucket: "user" });
      return;
    }
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      notifyError(new Error("Enter a duration from 1 minute to 24 hours"), { action: "validate-time-entry-duration", fallback: "Enter a duration from 1 minute to 24 hours", bucket: "user" });
      return;
    }

    const originalDate = localDayKey(new Date(entry.startedAt));
    try {
      await updateEntry.mutateAsync({
        entryId: entry.id,
        minutes,
        ...(editDate !== originalDate
          ? {
              date: editDate,
              timezoneOffsetMinutes: new Date(
                `${editDate}T12:00:00`
              ).getTimezoneOffset(),
            }
          : {}),
      });
      cancelEditing();
    } catch (error) {
      notifyError(error, { action: "edit-time-entry", fallback: "Unable to edit time entry" });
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
    <>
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
        {timeFormatter.format(new Date(entry.startedAt))} – {entry.endedAt
          ? timeFormatter.format(new Date(entry.endedAt))
          : entry.pausedAt
            ? "Paused"
            : "Now"}
      </span>
      {isEditing ? (
        <div className="flex items-center gap-2">
          <input
            autoFocus
            aria-label="Hours for time entry"
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            value={editHours}
            onChange={(event) => setEditHours(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void save();
              if (event.key === "Escape") cancelEditing();
            }}
            className="w-16 border-x-0 border-t-0 border-b border-border bg-transparent px-1.5 py-0.5 text-white-black outline-none"
            placeholder="Hours"
          />
          <input
            aria-label="Minutes for time entry"
            type="number"
            inputMode="numeric"
            min="0"
            max="59"
            step="1"
            value={editMinutes}
            onChange={(event) => setEditMinutes(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void save();
              if (event.key === "Escape") cancelEditing();
            }}
            className="w-16 border-x-0 border-t-0 border-b border-border bg-transparent px-1.5 py-0.5 text-white-black outline-none"
            placeholder="Minutes"
          />
          <input
            aria-label="Date for time entry"
            type="date"
            value={editDate}
            onChange={(event) => setEditDate(event.target.value)}
            onClick={(event) => event.currentTarget.showPicker?.()}
            onKeyDown={(event) => {
              if (event.key === "Enter") void save();
              if (event.key === "Escape") cancelEditing();
            }}
            className="w-32 border-x-0 border-t-0 border-b border-border bg-transparent px-1.5 py-0.5 text-white-black outline-none dark:[&::-webkit-calendar-picker-indicator]:invert"
          />
          <button
            type="button"
            className="text-text-light-gray hover:text-white-black"
            disabled={updateEntry.isPending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void save()}
          >
            Save
          </button>
          <button
            type="button"
            className="text-text-light-gray hover:text-white-black"
            onClick={cancelEditing}
          >
            Cancel
          </button>
        </div>
      ) : (
        canManageEntry && (
          <div className="flex items-center gap-3">
            {!entry.endedAt && isOwnEntry && (
              <>
                <button
                  type="button"
                  className="text-text-light-gray hover:text-white-black"
                  disabled={entry.pausedAt ? isResuming : isPausing}
                  onClick={() =>
                    void (entry.pausedAt
                      ? onResume(entry.taskId)
                      : onPause(entry.taskId))
                  }
                >
                  {entry.pausedAt ? "Resume" : "Pause"}
                </button>
                <button
                  type="button"
                  className="text-text-light-gray hover:text-white-black"
                  disabled={isStopping}
                  onClick={() => void onStop(entry.taskId)}
                >
                  Stop
                </button>
              </>
            )}
            {entry.endedAt && (
              <button
                type="button"
                className="text-text-light-gray hover:text-white-black"
                onClick={startEditing}
              >
                Edit
              </button>
            )}
            <button
              type="button"
              className="text-text-light-gray hover:text-white-black"
              disabled={deleteEntry.isPending}
              onClick={() => void remove()}
            >
              Delete
            </button>
          </div>
        )
      )}
    </>
  );
}
