import {
  type buildRanges,
  defaultCustomRange,
  type listTeams,
  memberLabel,
  type MinimalBoard,
  type RangeMode,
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
