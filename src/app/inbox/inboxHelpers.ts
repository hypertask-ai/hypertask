import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { resolveInboxFocusScroll } from "@/lib/inboxFocusScroll";
import type { INotification, ITask } from "@/models/model";

type InboxGoTarget = "defaultSplit" | "Calendar" | "Drafts" | "Scheduled";

const INBOX_GO_TARGETS: Partial<Record<number, InboxGoTarget>> = {
  [KeyCodes.I]: "defaultSplit",
  [KeyCodes.C]: "Calendar",
  [KeyCodes.D]: "Drafts",
  [KeyCodes.U]: "Scheduled",
};

export const resolveInboxGoTarget = (
  keyCode: number,
  now: number,
  armedAt: number | null,
  delayMs: number,
): InboxGoTarget | null => {
  if (!armedAt || now - armedAt >= delayMs) return null;
  return INBOX_GO_TARGETS[keyCode] ?? null;
};

export const resolveInboxTabTarget = (
  currentSplit: number,
  splitCount: number,
  backwards: boolean,
): number => {
  if (backwards) return currentSplit !== 0 ? currentSplit - 1 : splitCount - 1;
  return currentSplit !== splitCount - 1 ? currentSplit + 1 : 0;
};

export const matchesInboxSearch = (notification: INotification, keyword: string) =>
  notification.task?.title?.toLowerCase().includes(keyword) ||
  notification.task?.ticketNumber?.toLowerCase().includes(keyword);

export const resolveCreateTaskSeed = (
  rows: INotification[][] | undefined,
  currSplit: number,
  currIdx: number,
) => {
  const focusedSplit = rows?.[currSplit];
  if (!focusedSplit || focusedSplit.length === 0) return null;
  const task: ITask = focusedSplit[currIdx].task;
  return {
    sectionId: task.sectionId!,
    sectionTitle: task.section,
    position: "top" as const,
    projectId: focusedSplit[currIdx].projectId,
  };
};

export const resolveSubTaskSeed = (
  rows: INotification[] | undefined,
  currIdx: number,
) => {
  if (!rows || !rows[currIdx]) return null;
  const task: ITask = rows[currIdx].task;
  return {
    sectionId: task.sectionId!,
    sectionTitle: task.section,
    position: "top" as const,
    parentTask: {
      title: task.title,
      id: task.id,
      ticketNumber: task.ticketNumber,
    },
  };
};

export const scrollInboxToInitialRow = (
  rows: INotification[][] | undefined,
  currSplit: number,
  rowIndex: number,
  setGlobalFocus: (focus: { currSplit: number; currIdx: number }) => void,
): void => {
  if (!rows) return;
  if (!rows[currSplit])
    setGlobalFocus({ currSplit: inboxConfig.navigation.defaultSplitIndex, currIdx: 0 });
  const element = document.getElementById(`inbox-${rows[currSplit][rowIndex]?.id}`);
  if (!element) return;
  const behavior =
    window.innerWidth < 760 ? inboxConfig.scroll.mobileBehavior : inboxConfig.scroll.desktopBehavior;
  element.scrollIntoView({ block: "center", behavior });
};

export const reconcileInboxRows = (
  rows: INotification[][] | undefined,
  currSplit: number | undefined,
  currIdx: number | undefined,
  trigger: "ShowAll" | undefined,
  setGlobalFocus: (focus: { currSplit: number; currIdx: number }) => void,
  setRowGroups: (rows: INotification[][] | undefined) => void,
  setFirstRows: (rows: INotification[] | undefined) => void,
  setSelected: (notification: INotification | null | undefined) => void,
  focusedIdRef: { current: string | null },
): void => {
  try {
    let effectiveSplit = currSplit ?? 0;
    if (rows && !rows[effectiveSplit]) {
      effectiveSplit = inboxConfig.navigation.defaultSplitIndex;
      setGlobalFocus({ currSplit: effectiveSplit, currIdx: 0 });
    } else if (trigger === "ShowAll" && rows) {
      effectiveSplit = rows.length - 1;
      setGlobalFocus({ currSplit: effectiveSplit, currIdx: 0 });
    }

    setRowGroups(rows);
    setFirstRows(rows?.[0]);
    const selectedRow = rows?.[0]?.[currIdx ?? 0];
    if (selectedRow) setSelected(selectedRow);

    const focusedRow = rows?.[effectiveSplit]?.[currIdx ?? 0];
    const focusedId = focusedRow ? String(focusedRow.id) : null;
    const previousFocusedId = focusedIdRef.current;
    focusedIdRef.current = focusedId;
    const focusedRowStillListed =
      previousFocusedId !== null &&
      rows?.[effectiveSplit]?.some(
        (notification) => String(notification.id) === previousFocusedId,
      ) === true;

    const focusScroll = resolveInboxFocusScroll({
      keepsScroll: true,
      focusedRowStillListed,
    });
    if (!focusScroll.scroll) return;
    const scrollOptions = { behavior: "instant" as ScrollBehavior, block: focusScroll.block };
    const inboxElement = focusedId
      ? document.getElementById(`inbox-${focusedId}`)
      : null;
    if (inboxElement) inboxElement.scrollIntoView(scrollOptions);
    else
      document
        .getElementById(`tab-${effectiveSplit}`)
        ?.scrollIntoView({ ...scrollOptions, inline: "center" });
  } catch (error) {
    console.log("🚀 ~ reconcileInboxRows ~ error:", error);
  }
};
