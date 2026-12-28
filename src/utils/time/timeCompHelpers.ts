import {
  type buildRanges,
  defaultCustomRange,
  isRunningParam,
  type listTeams,
  localDayKey,
  memberLabel,
  type MinimalBoard,
  parseGroupMode,
  type RangeMode,
  splitParamValues,
  type TeamMember,
  timeFormatter,
  validBoardIds,
} from "@/app/time/timeReportHelpers";
import type { TimeReportEntry } from "@/hooks/Task Detail/useTimeTracking";
import type { IProject } from "@/models/model";

type ParamUpdates = Record<string, string | null>;
type PresetRanges = ReturnType<typeof buildRanges>;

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

export function resolveReportScope(
  boards: MinimalBoard[],
  teams: ReturnType<typeof listTeams>,
  boardValues: string[],
  teamFromUrl: string | null | undefined,
  currentProject: Pick<IProject, "teamId"> | null
) {
  const boardFromUrl = boards.find((candidate) =>
    boardValues.includes(String(candidate.id))
  );
  const selectedTeamId =
    teams.find((teamOption) => teamOption.teamId === teamFromUrl)?.teamId ??
    boardFromUrl?.teamId ??
    teams.find((teamOption) => teamOption.teamId === currentProject?.teamId)?.teamId ??
    teams[0]?.teamId ??
    "";
  const boardsForTeam = boards.filter((candidate) => candidate.teamId === selectedTeamId);
  const selectedBoardIds = validBoardIds(boardValues);
  const selectedBoard =
    selectedBoardIds.length === 1
      ? boards.find((candidate) => String(candidate.id) === selectedBoardIds[0])
      : undefined;
  const entryBoard = selectedBoardIds.length === 1 ? selectedBoardIds[0] : undefined;
  return { selectedTeamId, boardsForTeam, selectedBoardIds, selectedBoard, entryBoard };
}

export function defaultScopeUpdate(team: string, from: string, to: string): ParamUpdates {
  return { team, board: null, user: null, from, to, group: "day" };
}

export function rangeModeUpdate(
  mode: RangeMode,
  ranges: PresetRanges,
  todayKey: string
): ParamUpdates {
  if (mode === "all") return { from: null, to: null, range: null };
  if (mode === "custom") return defaultCustomRange(todayKey);
  return { from: ranges[mode].from, to: ranges[mode].to, range: null };
}

export function resolveUserValues(values: string[], currentUserId: number | null) {
  return values.map((value) =>
    value === "me" && currentUserId ? String(currentUserId) : value
  );
}

export function boardOption(board: MinimalBoard) {
  return {
    value: String(board.id),
    label: board.title ?? board.name ?? `Board ${board.id}`,
  };
}

export function memberOption(member: TeamMember) {
  return { value: String(member.id), label: memberLabel(member) };
}

export function keepVisibleIds(previous: Set<number>, entries: TimeReportEntry[]) {
  const visibleIds = new Set(entries.map((entry) => entry.id));
  const next = new Set([...previous].filter((id) => visibleIds.has(id)));
  return next.size === previous.size ? previous : next;
}

export function resolveCurrentUserId(id: unknown) {
  return Number.isInteger(Number(id)) ? Number(id) : null;
}

export function parseReportParams(
  params: Pick<URLSearchParams, "get" | "getAll"> | null | undefined
) {
  return {
    boardValues: splitParamValues(params?.getAll("board")),
    task: params?.get("task") || undefined,
    userValues: splitParamValues(params?.getAll("user")),
    from: params?.get("from") || undefined,
    to: params?.get("to") || undefined,
    running: isRunningParam(params?.get("running")),
    group: parseGroupMode(params?.get("group")),
  };
}

export function userFilterUpdate(values: string[]): ParamUpdates {
  return { user: values.length ? values.join(",") : null };
}

export function runningFilterUpdate(value: string): ParamUpdates {
  return { running: value === "running" ? "1" : null };
}

export function hasActiveTimer(entries: TimeReportEntry[]) {
  return entries.some((entry) => !entry.endedAt && !entry.pausedAt);
}

export function hasUnmanagedEntries(entries: TimeReportEntry[], currentUserId: number | null) {
  return entries.some((entry) => entry.userId !== currentUserId && !entry.canManage);
}

export function allEntriesSelected(entries: TimeReportEntry[], selectedIds: Set<number>) {
  return entries.every((entry) => selectedIds.has(entry.id));
}

export function entryRefs(entries: TimeReportEntry[]) {
  return entries.map((entry) => ({ entryId: entry.id, taskId: entry.taskId }));
}

export function newEntryPayload(taskId: number, date: string, minutes: number) {
  return {
    taskId,
    date,
    minutes,
    timezoneOffsetMinutes: new Date(`${date}T12:00:00`).getTimezoneOffset(),
  };
}

export function entryBoardHint(selectedBoardCount: number) {
  return selectedBoardCount > 1
    ? "Pick one board above to add an entry."
    : "Pick a board above to add an entry.";
}

export function handleEntryKey(key: string, submit: () => Promise<void>, cancel?: () => void) {
  if (key === "Enter") void submit();
  if (key === "Escape") cancel?.();
}

export function entryDraft(startedAt: string, seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return {
    date: localDayKey(new Date(startedAt)),
    hours: String(Math.floor(minutes / 60)),
    minutes: String(minutes % 60),
  };
}

export type EntryDraft = ReturnType<typeof entryDraft>;
