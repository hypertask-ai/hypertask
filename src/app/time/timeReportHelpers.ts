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

export const selectClassName =
  "h-9 w-full rounded-[5px] border-x-0 border-t-0 border-b border-border bg-containerBackground px-3 text-[14px] text-white-black outline-none";
export const inputClassName =
  "h-9 w-full border-x-0 border-t-0 border-b border-border bg-transparent px-1 text-[14px] text-white-black outline-none placeholder:text-text-light-gray disabled:cursor-not-allowed disabled:opacity-50 dark:[&::-webkit-calendar-picker-indicator]:invert";
export const buttonClassName =
  "inline-flex h-9 items-center justify-center gap-2 rounded-[5px] border border-border px-3 text-[14px] font-medium text-white-black transition hover:bg-hover-active disabled:cursor-not-allowed disabled:opacity-50";
export const timeReportSurfaceClassName =
  "flex flex-col gap-8 rounded-[5px] bg-cardBackground p-4 shadow-md sm:p-5";

export const rangeOptions: Array<{ value: RangeMode; label: string }> = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "week", label: "This week" },
  { value: "lastWeek", label: "Last week" },
  { value: "month", label: "This month" },
  { value: "lastMonth", label: "Last month" },
  { value: "all", label: "All" },
  { value: "custom", label: "Custom range" },
];

export function entryEndLabel(entry: TimeReportEntry) {
  if (entry.endedAt) return timeFormatter.format(new Date(entry.endedAt));
  return entry.pausedAt ? "Paused" : "Now";
}

export function timeReportPath(
  current: string | undefined,
  updates: Record<string, string | null>
) {
  const next = new URLSearchParams(current);
  Object.entries(updates).forEach(([key, value]) => {
    if (value === null) next.delete(key);
    else next.set(key, value);
  });
  const query = next.toString();
  return `/time${query ? `?${query}` : ""}`;
}

export function resolveReportScope(
  boards: MinimalBoard[],
  teams: ReturnType<typeof listTeams>,
  boardValues: string[],
  teamFromUrl: string | null | undefined,
  currentProject: Pick<IProject, "teamId"> | null
) {
  const boardFromUrl = boards.find((candidate) => boardValues.includes(String(candidate.id)));
  const selectedTeamId =
    teams.find((team) => team.teamId === teamFromUrl)?.teamId ??
    boardFromUrl?.teamId ??
    teams.find((team) => team.teamId === currentProject?.teamId)?.teamId ??
    teams[0]?.teamId ??
    "";
  const selectedBoardIds = validBoardIds(boardValues);
  const entryBoard = selectedBoardIds.length === 1 ? selectedBoardIds[0] : undefined;
  return {
    selectedTeamId,
    boardsForTeam: boards.filter((candidate) => candidate.teamId === selectedTeamId),
    selectedBoardIds,
    selectedBoard: entryBoard
      ? boards.find((candidate) => String(candidate.id) === entryBoard)
      : undefined,
    entryBoard,
  };
}

export function defaultScopeUpdate(team: string, from: string, to: string) {
  return { team, board: null, user: null, from, to, group: "day" };
}

export function rangeModeUpdate(
  mode: RangeMode,
  ranges: ReturnType<typeof buildRanges>,
  todayKey: string
): Record<string, string | null> {
  if (mode === "all") return { from: null, to: null, range: null };
  if (mode === "custom") return defaultCustomRange(todayKey);
  return { from: ranges[mode].from, to: ranges[mode].to, range: null };
}

export function resolveUserValues(values: string[], currentUser: number | null) {
  return values.map((value) => (value === "me" && currentUser ? String(currentUser) : value));
}

export function boardOption(board: MinimalBoard) {
  return { value: String(board.id), label: board.title ?? board.name ?? `Board ${board.id}` };
}

export function memberOption(member: TeamMember) {
  return { value: String(member.id), label: memberLabel(member) };
}

export function keepVisibleIds(previous: Set<number>, entries: TimeReportEntry[]) {
  const visibleIds = new Set(entries.map((entry) => entry.id));
  const next = new Set([...previous].filter((id) => visibleIds.has(id)));
  return next.size === previous.size ? previous : next;
}

export function withSelection(previous: Set<number>, ids: number[], selected: boolean) {
  const next = new Set(previous);
  ids.forEach((id) => (selected ? next.add(id) : next.delete(id)));
  return next;
}

export function canDeleteEntries(entries: TimeReportEntry[], currentUser: number | null) {
  return entries.every((entry) => entry.userId === currentUser || entry.canManage);
}

export function summarizeBulkDelete(
  entries: TimeReportEntry[],
  results: Array<{ entryId: number; success: boolean }>
) {
  const deletedIds = new Set(
    results.filter((result) => result.success).map((result) => result.entryId)
  );
  const deleted = deletedIds.size;
  const failed = results.length - deleted;
  return {
    remainingIds: new Set(entries.map((entry) => entry.id).filter((id) => !deletedIds.has(id))),
    deleted,
    failed,
    message: `Deleted ${deleted}, failed ${failed}`,
  };
}

export function bulkDeletePrompt(count: number) {
  return `Delete ${count} selected time ${count === 1 ? "entry" : "entries"}?`;
}
