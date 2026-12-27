import type { BoardTaskSearchResult, TimeReportEntry } from "@/hooks/Task Detail/useTimeTracking";

export type GroupMode = "day" | "task" | "user";
export type PresetRange =
  | "today"
  | "yesterday"
  | "week"
  | "lastWeek"
  | "month"
  | "lastMonth";
export type RangeMode = PresetRange | "all" | "custom";

export interface MinimalBoard {
  id: number;
  title?: string | null;
  name?: string | null;
  teamId?: string | null;
  team?: {
    id: string;
    title: string;
  } | null;
}

export interface TeamMember {
  id: number;
  displayName?: string | null;
  email?: string | null;
  name?: string | null;
}

export interface TeamMembersResponse {
  owner?: TeamMember | null;
  members?: TeamMember[];
}

const dayFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});

export const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export const selectClassName =
  "h-9 w-full rounded-[5px] border-x-0 border-t-0 border-b border-border bg-containerBackground px-3 text-[14px] text-white-black outline-none";
export const inputClassName =
  "h-9 w-full border-x-0 border-t-0 border-b border-border bg-transparent px-1 text-[14px] text-white-black outline-none placeholder:text-text-light-gray disabled:cursor-not-allowed disabled:opacity-50 dark:[&::-webkit-calendar-picker-indicator]:invert";
export const buttonClassName =
  "inline-flex h-9 items-center justify-center gap-2 rounded-[5px] border border-border px-3 text-[14px] font-medium text-white-black transition hover:bg-hover-active disabled:cursor-not-allowed disabled:opacity-50";
export const timeReportSurfaceClassName =
  "flex flex-col gap-8 rounded-[5px] bg-cardBackground p-4 shadow-md sm:p-5";

export function localDayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;
}

export function dayLabel(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);

  if (localDayKey(date) === localDayKey(today)) return "Today";
  if (localDayKey(date) === localDayKey(yesterday)) return "Yesterday";
  return dayFormatter.format(date);
}

export function ticketLabel(entry: TimeReportEntry) {
  return entry.task.ticketNumber ?? String(entry.task.uniqueIndex);
}

export function taskSearchLabel(task: BoardTaskSearchResult) {
  return `${task.ticketNumber ?? task.uniqueIndex} ${task.title}`;
}

export function entrySeconds(entry: TimeReportEntry, now: number) {
  return entry.endedAt || entry.pausedAt
    ? entry.seconds
    : Math.max(0, Math.floor((now - new Date(entry.startedAt).getTime()) / 1000));
}

export function buildRange(kind: PresetRange) {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(from);

  if (kind === "yesterday") {
    from.setDate(from.getDate() - 1);
    to.setTime(from.getTime());
  } else if (kind === "week" || kind === "lastWeek") {
    const daysSinceMonday = (from.getDay() + 6) % 7;
    from.setDate(from.getDate() - daysSinceMonday - (kind === "lastWeek" ? 7 : 0));
    to.setTime(from.getTime());
    to.setDate(to.getDate() + 6);
  } else if (kind === "month" || kind === "lastMonth") {
    from.setDate(1);
    if (kind === "lastMonth") from.setMonth(from.getMonth() - 1);
    to.setFullYear(from.getFullYear(), from.getMonth() + 1, 0);
  }

  to.setHours(23, 59, 59, 999);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function startOfDayIso(dayKey: string) {
  return new Date(`${dayKey}T00:00:00`).toISOString();
}

export function endOfDayIso(dayKey: string) {
  return new Date(`${dayKey}T23:59:59.999`).toISOString();
}

export function formatCsvDuration(seconds: number) {
  const totalMinutes = Math.floor(seconds / 60);
  return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, "0")}`;
}

export function csvField(value: string | number) {
  const raw = String(value);
  const safe = /^[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function filenameSlug(value: string) {
  return (
    value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "board"
  );
}

export function memberLabel(member: TeamMember) {
  return member.displayName || member.email || member.name || `User ${member.id}`;
}

export function summarizeEntries(entries: TimeReportEntry[], now: number) {
  const perUser = new Map<number, { id: number; name: string; seconds: number }>();
  let total = 0;
  entries.forEach((entry) => {
    const seconds = entrySeconds(entry, now);
    total += seconds;
    const subtotal = perUser.get(entry.userId) ?? {
      id: entry.userId,
      name: entry.userName,
      seconds: 0,
    };
    subtotal.seconds += seconds;
    perUser.set(entry.userId, subtotal);
  });
  return { total, perUser: [...perUser.values()] };
}

export function groupEntries(completedEntries: TimeReportEntry[], group: GroupMode) {
  const result = new Map<
    string,
    { key: string; label: string; entries: TimeReportEntry[] }
  >();
  completedEntries.forEach((entry) => {
    const key =
      group === "day"
        ? localDayKey(new Date(entry.startedAt))
        : group === "task"
          ? String(entry.taskId)
          : String(entry.userId);
    const label =
      group === "day"
        ? dayLabel(entry.startedAt)
        : group === "task"
          ? `${ticketLabel(entry)} ${entry.task.title}`
          : entry.userName;
    const existing = result.get(key);
    if (existing) existing.entries.push(entry);
    else result.set(key, { key, label, entries: [entry] });
  });
  return [...result.values()];
}
