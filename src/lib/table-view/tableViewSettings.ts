import {
  DEFAULT_TABLE_COLUMNS,
  TABLE_COLUMN_KEYS,
  isCustomFieldColumnKey,
  normalizeTableVisibleColumns,
  type TableColumnKey,
} from "@/utils/helperFunctions/Views/TableColumnsHelperFunctions";

export const TABLE_SORT_LEVEL_LIMIT = 3;
export const TABLE_COLUMN_WIDTH_MIN = 60;
export const TABLE_COLUMN_WIDTH_MAX = 2000;

export type TableSortLevel = { column: string; direction: "asc" | "desc" };
export type TableColumnSettings = { keys: string[]; widths: Record<string, number> };

const STATIC_KEYS = new Set<string>(TABLE_COLUMN_KEYS);
const DIRECTIONS = new Set(["asc", "desc"]);

export const isTableColumnKey = (column: string): boolean =>
  STATIC_KEYS.has(column) || /^customField:[0-9a-f-]{36}$/i.test(column);

export const sanitizeTableSortStack = (value: unknown): TableSortLevel[] => {
  if (!Array.isArray(value)) return [];
  const stack: TableSortLevel[] = [];
  const seen = new Set<string>();
  for (const level of value) {
    if (stack.length === TABLE_SORT_LEVEL_LIMIT) break;
    if (!level || typeof level !== "object") continue;
    const column = (level as { column?: unknown }).column;
    const direction = (level as { direction?: unknown }).direction;
    if (typeof column !== "string" || !isTableColumnKey(column) || seen.has(column)) continue;
    if (typeof direction !== "string" || !DIRECTIONS.has(direction)) continue;
    seen.add(column);
    stack.push({ column, direction: direction as "asc" | "desc" });
  }
  return stack;
};

export const storedTableSortStack = (value: unknown): TableSortLevel[] | null => {
  const stack = sanitizeTableSortStack(value);
  return stack.length ? stack : null;
};

export const applyTableSortClick = (
  sortState: readonly TableSortLevel[],
  column: string,
  shiftKey: boolean,
  initial: "asc" | "desc",
  allowStack: boolean,
): TableSortLevel[] => {
  const existingIndex = sortState.findIndex((level) => level.column === column);
  if (shiftKey && allowStack) {
    if (existingIndex >= 0) {
      return sortState.map((level, index) =>
        index === existingIndex
          ? { ...level, direction: level.direction === "asc" ? "desc" : "asc" }
          : level,
      );
    }
    if (sortState.length === TABLE_SORT_LEVEL_LIMIT) return [...sortState];
    return [...sortState, { column, direction: initial }];
  }
  if (sortState[0]?.column !== column) return [{ column, direction: initial }];
  if (sortState[0].direction === initial) {
    return [{ column, direction: initial === "asc" ? "desc" : "asc" }];
  }
  return [];
};

const isStoredColumnKey = (key: string): boolean =>
  (TABLE_COLUMN_KEYS as readonly string[]).includes(key) || isCustomFieldColumnKey(key);

export const sanitizeTableColumns = (value: unknown): TableColumnSettings | null => {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as { keys?: unknown; widths?: unknown };
  if (!Array.isArray(record.keys) || record.keys.length === 0) return null;
  const validKeys = record.keys.filter((key): key is string => typeof key === "string" && isStoredColumnKey(key));
  if (!validKeys.length) return null;
  const keys = normalizeTableVisibleColumns(validKeys);
  const widths: Record<string, number> = {};
  if (record.widths && typeof record.widths === "object" && !Array.isArray(record.widths)) {
    for (const [key, width] of Object.entries(record.widths as Record<string, unknown>)) {
      if (!isStoredColumnKey(key) || typeof width !== "number" || !Number.isFinite(width)) continue;
      widths[key] = Math.max(TABLE_COLUMN_WIDTH_MIN, Math.min(TABLE_COLUMN_WIDTH_MAX, Math.round(width)));
    }
  }
  return { keys, widths };
};

export const resolveTableColumns = (saved: TableColumnSettings | null): TableColumnSettings =>
  saved ?? { keys: [...DEFAULT_TABLE_COLUMNS], widths: {} };

export const hideTableColumn = (settings: TableColumnSettings, key: TableColumnKey | string): TableColumnSettings => {
  if (key === "ticket" || key === "title") return settings;
  return { ...settings, keys: settings.keys.filter((column) => column !== key) };
};

export const hideColumnOnView = (
  views: Record<string, TableColumnSettings | null>,
  viewId: string,
  key: string,
): Record<string, TableColumnSettings | null> => ({
  ...views,
  [viewId]: hideTableColumn(resolveTableColumns(views[viewId] ?? null), key),
});

export type StoredTableView = {
  id: string;
  table_sort_column: string | null;
  table_sort_direction: string | null;
  table_sort_stack: TableSortLevel[] | null;
  table_columns: TableColumnSettings | null;
};

export type TableBoard = {
  defaultViewId: string;
  appliedViewId: string | null;
  unsavedViewId: string | null;
  views: StoredTableView[];
};

export type TableSettingsPersist = {
  persistStack: boolean;
  persistColumns: boolean;
  table_sort_column: string | null;
  table_sort_direction: string | null;
  table_sort_stack: TableSortLevel[] | null;
  table_columns: TableColumnSettings | null;
};

export const tableSettingsTargetIds = (input: {
  viewId: string;
  appliedViewId: string | null;
  defaultViewId: string | null;
  unsavedViewId: string | null;
}): string[] => {
  const ids = [input.viewId];
  const draftCoversView = input.unsavedViewId != null
    && input.unsavedViewId !== input.viewId
    && (input.appliedViewId === input.viewId
      || (input.appliedViewId == null && input.defaultViewId === input.viewId));
  if (draftCoversView && input.unsavedViewId) ids.push(input.unsavedViewId);
  return ids;
};

export const tableSettingsPatch = (settings: TableSettingsPersist): Partial<StoredTableView> => ({
  ...(settings.persistStack ? {
    table_sort_column: settings.table_sort_column,
    table_sort_direction: settings.table_sort_direction,
    table_sort_stack: settings.table_sort_stack,
  } : {}),
  ...(settings.persistColumns ? {
    table_columns: settings.table_columns,
  } : {}),
});

export const commitTableSettings = (
  board: TableBoard,
  viewId: string,
  settings: TableSettingsPersist,
): TableBoard => {
  const ids = new Set(tableSettingsTargetIds({
    viewId,
    appliedViewId: board.appliedViewId,
    defaultViewId: board.defaultViewId,
    unsavedViewId: board.unsavedViewId,
  }));
  const patch = tableSettingsPatch(settings);
  return {
    ...board,
    views: board.views.map((view) => ids.has(view.id) ? { ...view, ...patch } : view),
  };
};

export const switchTableBoard = (board: TableBoard, nextViewId: string): TableBoard => ({
  ...board,
  appliedViewId: nextViewId === board.defaultViewId ? null : nextViewId,
  unsavedViewId: null,
  views: board.unsavedViewId
    ? board.views.filter((view) => view.id !== board.unsavedViewId)
    : board.views,
});

export const projectFromTableBoard = (board: TableBoard) => {
  const view = (id: string | null) => board.views.find((item) => item.id === id) ?? null;
  return {
    project_view: {
      default_view: view(board.defaultViewId),
      user_project_views: [{
        appliedView: board.appliedViewId ? view(board.appliedViewId) : null,
        unsavedView: board.unsavedViewId ? view(board.unsavedViewId) : null,
      }],
    },
  };
};

const TRANSIENT_TAB_VIEW_PREFIX = "tab-unsaved:";
const TABLE_SETTING_FIELDS = [
  "table_sort_column",
  "table_sort_direction",
  "table_sort_stack",
  "table_columns",
] as const;

const pickTableSettings = (source: Record<string, any>): Record<string, any> => {
  const picked: Record<string, any> = {};
  for (const field of TABLE_SETTING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(source, field)) picked[field] = source[field];
  }
  return picked;
};

export const mergeTableViewSettingsResponse = (
  currentProjectView: Record<string, any> | null | undefined,
  serverProjectView: Record<string, any>,
): Record<string, any> => {
  const row = currentProjectView?.user_project_views?.[0];
  const transientView = row?.unsavedView;
  const transientId = typeof transientView?.id === "string" && transientView.id.startsWith(TRANSIENT_TAB_VIEW_PREFIX)
    ? transientView.id
    : typeof row?.unsavedViewId === "string" && row.unsavedViewId.startsWith(TRANSIENT_TAB_VIEW_PREFIX)
      ? row.unsavedViewId
      : null;
  if (!currentProjectView || !row || !transientView || !transientId) return serverProjectView;

  const baseViewId = transientId.slice(TRANSIENT_TAB_VIEW_PREFIX.length);
  const serverRow = serverProjectView?.user_project_views?.[0];
  const serverViews = [
    ...(Array.isArray(serverProjectView?.allViews) ? serverProjectView.allViews : []),
    serverProjectView?.default_view,
    serverRow?.appliedView,
    serverRow?.unsavedView,
  ].filter((view): view is Record<string, any> => Boolean(view) && typeof view === "object");
  const sourceView = serverViews.find((view) => view.id === baseViewId)
    ?? (baseViewId === "default"
      ? serverProjectView?.default_view
        ?? serverViews.find((view) => view.id === serverProjectView?.default_view_id)
      : undefined);
  if (!sourceView) return currentProjectView;

  const patch = pickTableSettings(sourceView);
  const patched = (view: Record<string, any>) => ({ ...view, ...patch });
  const currentViews = currentProjectView.user_project_views;
  const mergedRow = {
    ...row,
    appliedView: row.appliedView?.id === sourceView.id ? patched(row.appliedView) : row.appliedView,
    unsavedView: { ...transientView, ...patch },
  };

  return {
    ...currentProjectView,
    ...(Array.isArray(currentProjectView.allViews)
      ? {
          allViews: currentProjectView.allViews.map((view: Record<string, any>) =>
            view.id === sourceView.id ? patched(view) : view,
          ),
        }
      : {}),
    ...(currentProjectView.default_view?.id === sourceView.id
      ? { default_view: patched(currentProjectView.default_view) }
      : {}),
    user_project_views: [mergedRow, ...currentViews.slice(1)],
  };
};
