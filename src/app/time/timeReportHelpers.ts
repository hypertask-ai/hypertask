import type { BoardTaskSearchResult, TimeReportEntry } from "@/hooks/Task Detail/useTimeTracking";
import type { IProject } from "@/models/model";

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

export interface TimeEntryRowProps {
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
  selected: boolean;
  onSelect: (entryId: number, selected: boolean) => void;
  onOpenTimeLog: (entry: TimeReportEntry) => void;
}

export interface TimeLogTask {
  taskId: number;
  ticketId: string;
  title: string;
}

export function toTimeLogTask(entry: TimeReportEntry): TimeLogTask {
  return {
    taskId: entry.taskId,
    ticketId: ticketLabel(entry),
    title: entry.task.title,
  };
}

export function isValidEntryMinutes(minutes: number) {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
}

export function changedEntryDate(startedAt: string, date: string) {
  if (date === localDayKey(new Date(startedAt))) return {};
  return { date, timezoneOffsetMinutes: new Date(`${date}T12:00:00`).getTimezoneOffset() };
}

export function splitParamValues(values: string[] = []) {
  return values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

export function isRunningParam(value?: string | null) {
  return ["1", "true"].includes(value?.toLowerCase() ?? "");
}

export function parseGroupMode(value?: string | null): GroupMode {
  return value === "task" || value === "user" ? value : "day";
}

export function buildRanges() {
  return {
    today: buildRange("today"),
    yesterday: buildRange("yesterday"),
    week: buildRange("week"),
    lastWeek: buildRange("lastWeek"),
    month: buildRange("month"),
    lastMonth: buildRange("lastMonth"),
  };
}

export function resolveActiveRange(
  ranges: ReturnType<typeof buildRanges>,
  range?: string | null,
  from?: string,
  to?: string
): RangeMode {
  if (range === "custom") return "custom";
  if (!from && !to) return "all";
  return (
    (Object.keys(ranges) as PresetRange[]).find(
      (preset) => ranges[preset].from === from && ranges[preset].to === to
    ) ?? "custom"
  );
}

export function defaultCustomRange(todayKey: string) {
  const start = new Date();
  start.setDate(start.getDate() - 6);
  return {
    from: startOfDayIso(localDayKey(start)),
    to: endOfDayIso(todayKey),
    range: "custom",
  };
}

export function rangeFromUpdate(dayKey: string, to?: string): Record<string, string | null> {
  if (!dayKey) return { from: null };
  const from = startOfDayIso(dayKey);
  return to && from > to ? { from, to: endOfDayIso(dayKey) } : { from };
}

export function rangeToUpdate(dayKey: string, from?: string): Record<string, string | null> {
  if (!dayKey) return { to: null };
  const to = endOfDayIso(dayKey);
  return from && to < from ? { to, from: startOfDayIso(dayKey) } : { to };
}

export function listTeams(
  boards: MinimalBoard[],
  currentProject: Pick<IProject, "teamId" | "team"> | null
) {
  const result = new Map<string, { teamId: string; title: string }>();
  boards.forEach((candidate) => {
    if (!candidate.teamId || result.has(candidate.teamId)) return;
    const currentTeamTitle =
      currentProject?.teamId === candidate.teamId ? currentProject.team?.title : undefined;
    result.set(candidate.teamId, {
      teamId: candidate.teamId,
      title: candidate.team?.title ?? currentTeamTitle ?? "Team",
    });
  });
  return [...result.values()];
}

export function validBoardIds(values: string[]) {
  return [...new Set(values.filter((value) => Number.isInteger(Number(value)) && Number(value) > 0))];
}

export function uniqueMembers(response?: TeamMembersResponse) {
  const candidates = [
    ...(response?.owner ? [response.owner] : []),
    ...(Array.isArray(response?.members) ? response.members : []),
  ];
  return [...new Map(candidates.map((member) => [member.id, member] as const)).values()];
}

export function buildTimeReportCsv(entries: TimeReportEntry[], now: number) {
  const rows = entries.map((entry) => {
    const seconds = entrySeconds(entry, now);
    return [
      localDayKey(new Date(entry.startedAt)),
      timeFormatter.format(new Date(entry.startedAt)),
      entry.endedAt ? timeFormatter.format(new Date(entry.endedAt)) : "",
      formatCsvDuration(seconds),
      (seconds / 3600).toFixed(2),
      ticketLabel(entry),
      entry.task.title,
      entry.task.projectName,
      entry.userName,
    ];
  });
  return [
    ["Date", "Start", "End", "Duration", "Hours", "Ticket", "Task", "Board", "User"],
    ...rows,
  ]
    .map((row) => row.map(csvField).join(","))
    .join("\r\n");
}

export function timeReportFilename(board?: MinimalBoard) {
  const scope = board ? filenameSlug(board.title ?? board.name ?? "board") : "all-boards";
  return `time-${scope}-${localDayKey(new Date())}.csv`;
}
