export const STALE_WARN_DAYS = 7;
export const STALE_HOT_DAYS = 20;

export function notStaleFilterHint(warnDays?: number | null): string {
  return `No comment and no column move in ${warnDays ?? STALE_WARN_DAYS} days hides a card.`;
}

export interface StalenessThresholds {
  warnDays?: number | null;
  hotDays?: number | null;
}

export function daysSince(
  date: Date | string | null | undefined,
  now?: number,
): number | null {
  if (!date) return null;

  const timestamp = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (Number.isNaN(timestamp)) return null;

  return Math.max(0, Math.floor(((now ?? Date.now()) - timestamp) / 86_400_000));
}

export type StalenessLevel = "none" | "warn" | "hot";

export function stalenessLevel(
  days: number | null,
  thresholds?: StalenessThresholds,
): StalenessLevel {
  const warnDays = thresholds?.warnDays ?? STALE_WARN_DAYS;
  const hotDays = thresholds?.hotDays ?? STALE_HOT_DAYS;
  if (days === null || days < warnDays) return "none";
  if (days >= hotDays) return "hot";
  return "warn";
}

export interface TaskStaleness {
  daysOnBoard: number | null;
  daysInColumn: number | null;
  daysSinceLastComment: number | null;
  level: StalenessLevel;
  sectionChangedAt?: string;
  lastCommentAt?: string;
}

export function formatKanbanStalenessLine(
  staleness: Pick<
    TaskStaleness,
    "daysOnBoard" | "daysInColumn" | "daysSinceLastComment" | "level"
  > & { commentLevel: StalenessLevel },
  showFresh = false,
): string | null {
  if ((!showFresh && staleness.level === "none") || staleness.daysInColumn === null) {
    return null;
  }

  const boardAge =
    staleness.daysOnBoard === null ? "" : `${staleness.daysOnBoard}d on board · `;
  const commentAge =
    staleness.commentLevel === "none" ||
    staleness.daysSinceLastComment === null
      ? ""
      : ` · no comment for ${staleness.daysSinceLastComment}d`;

  return `${boardAge}${staleness.daysInColumn}d in column${commentAge}`;
}

const toIso = (date: Date | string | null | undefined): string | undefined =>
  date ? new Date(date).toISOString() : undefined;

export function taskStaleness(task: {
  createdAt?: Date | string | null;
  sectionChangedAt?: Date | string | null;
  lastCommentAt?: Date | string | null;
}, thresholds?: StalenessThresholds, now?: number): TaskStaleness {
  const daysInColumn = daysSince(task.sectionChangedAt ?? task.createdAt, now);
  const daysSinceLastComment = daysSince(task.lastCommentAt ?? task.createdAt, now);
  const columnLevel = stalenessLevel(daysInColumn, thresholds);
  const commentLevel = stalenessLevel(daysSinceLastComment, thresholds);
  const level: StalenessLevel =
    columnLevel === "hot" || commentLevel === "hot"
      ? "hot"
      : columnLevel === "warn" || commentLevel === "warn"
      ? "warn"
      : "none";

  return {
    daysOnBoard: daysSince(task.createdAt, now),
    daysInColumn,
    daysSinceLastComment,
    level,
    sectionChangedAt: toIso(task.sectionChangedAt),
    lastCommentAt: toIso(task.lastCommentAt),
  };
}
