import type { IUserDraft } from "@/hooks/General/useGetUserDrafts";
import type { BulkAction } from "@/hooks/MultiPages/useBulkActions";
import type { INotification, TRemoveFromInboxMode } from "@/models/model";
import type { CommentId } from "@/lib/ids";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { groupInboxItemsByDate } from "@/lib/inbox/inboxDateGroups";
import { inboxConfig } from "@/lib/configs/inbox.config";
import globalConstants from "@/lib/constants";

export interface InboxSplitProps {
  onLoadCallback: () => void;
  onContentReady?: () => void;
  selectedReset: INotification | null | undefined;
  _notifications: INotification[];
  index: number;
  value: number;
  markAsDone: (
    notification: INotification,
    index: number,
    mode: TRemoveFromInboxMode,
  ) => Promise<boolean | void>;
  starTaskUpdateInCache: (notification: INotification) => Promise<void>;
  initialFocus: number;
  resumesPosition?: boolean;
  updateNotification: (notificationIndex: string) => void;
  originProject: string;
  selectedSplit: string;
  disableRowButtons?: boolean;
  disableBulkActions?: boolean;
  disableNotificationSideEffects?: boolean;
  disableInboxFlow?: boolean;
  appShellRail?: boolean;
  reducedSearchActive?: boolean;
  queryKey?: readonly unknown[];
  draftSearchQuery?: string;
}

export const ticketFromInbox = ({ task, project }: Pick<INotification, "task" | "project">) =>
  task && project ? { ...task, project: task.project ?? { ...project, section: undefined } } : task;

export const commentIdHash = (commentId: number) =>
  inboxConfig.urls.commentHash(commentId as CommentId);

export const mentionedCommentHash = ({ type, commentId }: INotification) =>
  type === "Mentioned" && commentId ? commentIdHash(commentId) : "";

export const isSyntheticWaitingRow = ({ id, waitingOnSynthetic }: INotification) =>
  waitingOnSynthetic || String(id).startsWith("-");

export const rowStateClasses = ({ isBulkSelected, selected, hasRowActions }: {
  isBulkSelected: boolean;
  selected: boolean;
  hasRowActions: boolean;
}) => ({
  "sm:pr-[39px] md:pr-[calc(var(--inbox-text-left-offset)-4px)]": hasRowActions,
  "!bg-[#2178ca] border-[#c5c5c5] !text-white": isBulkSelected && selected,
  "!bg-[#2178ca] border-transparent !text-white": isBulkSelected && !selected,
  "md:bg-active-elementBg border-l-selected-item-border": selected && !isBulkSelected,
  "md:border-l-transparent bg-transparent": !selected && !isBulkSelected,
});

export const rowCheckboxStateClasses = (isBulkSelected: boolean) => ({
  "!bg-transparent border-white": isBulkSelected,
  "group-hover/selection_row:!visible !invisible hover:border-gray-400": !isBulkSelected,
});

export const toSubtaskLinkingInfo = (task: INotification["task"]) => ({
  id: task.id,
  projectId: task.projectId,
  section: task.section,
  sectionId: task.sectionId!,
  title: task.title,
  ticketNumber: task.ticketNumber,
});

const INBOX_IGNORED_ACTIVE_CLASSES = [
  "modal-open",
  "ProseMirror ProseMirror-focused",
  undefined,
];

export const shouldIgnoreInboxKeyTarget = (
  target: EventTarget | null,
  activeElement: Element | null | undefined,
  commandsOpen: boolean,
  modalOrInputActive: unknown,
): boolean => {
  const keyTarget = target instanceof Element ? target : null;
  return Boolean(
    keyTarget?.closest("input, textarea, select, [contenteditable]") ||
      modalOrInputActive ||
      commandsOpen ||
      activeElement?.getAttribute("role") === "dialog" ||
      activeElement?.id === "modalButtons" ||
      activeElement?.tagName === "INPUT" ||
      activeElement?.id === "htc" ||
      INBOX_IGNORED_ACTIVE_CLASSES.includes(activeElement?.className) ||
      activeElement?.id === "boardManager",
  );
};

export const createInboxKeyController = (): Record<
  number,
  { pressed: boolean }
> => ({
  ...globalConstants.multipleKeys,
});

export type InboxTimelineItem =
  | {
      kind: "notification";
      notification: INotification;
      notificationIndex: number;
      date: Date;
    }
  | {
      kind: "draft";
      draft: IUserDraft;
      date: Date;
    };

export type InboxKeyboardTimelineRow = {
  key: string;
  domId: string;
  item: InboxTimelineItem;
};

export type InboxTimeline = Record<
  string,
  { label: string; items: InboxTimelineItem[] }
>;

type InboxSnapshot = Parameters<typeof groupInboxItemsByDate>[2];

export const filterActiveDrafts = (
  drafts: IUserDraft[],
  notifications: INotification[],
  selectedSplit: string,
  searchQuery: string,
): IUserDraft[] => {
  const keyword = searchQuery.trim().toLowerCase();
  const taskIdsInSplit = new Set(notifications.map(({ taskId }) => taskId));
  const isAllSplit = selectedSplit === "All";

  return drafts.filter((draft) => {
    if (draft.type !== "Comment" || draft.saved === true) return false;
    if (!isAllSplit && !taskIdsInSplit.has(draft.taskId)) return false;
    if (!keyword) return true;

    return (
      draft.task.title.toLowerCase().includes(keyword) ||
      draft.task.ticketNumber?.toLowerCase().includes(keyword)
    );
  });
};

export const buildInboxTimeline = ({
  notifications,
  drafts,
  selectedSplit,
  snapshot,
  showBoardAccessRequests,
  ranked,
}: {
  notifications: INotification[];
  drafts: IUserDraft[];
  selectedSplit: string;
  snapshot: InboxSnapshot;
  showBoardAccessRequests: boolean;
  ranked: boolean;
}): InboxTimeline => {
  const timelineItems: InboxTimelineItem[] = [
    ...notifications
      .map((notification, notificationIndex) => ({
        kind: "notification" as const,
        notification,
        notificationIndex,
        date: new Date(notification.createdAt || 0),
      }))
      .filter(
        (item) =>
          showBoardAccessRequests ||
          item.notification.type !== "AgentBoardAccessRequest",
      ),
    ...drafts.map((draft) => ({
      kind: "draft" as const,
      draft,
      date: new Date(draft.updatedAt ?? 0),
    })),
  ];

  return groupInboxItemsByDate(
    ranked
      ? timelineItems.filter((item) => item.kind === "notification")
      : timelineItems,
    selectedSplit === "Blocked by you",
    snapshot,
    ranked,
  );
};

export const buildKeyboardRows = (
  timeline: InboxTimeline,
): InboxKeyboardTimelineRow[] =>
  Object.values(timeline).flatMap(({ items }) =>
    items.map((item) =>
      item.kind === "draft"
        ? {
            key: `draft-${item.draft.id}`,
            domId: `inbox-draft-${item.draft.id}`,
            item,
          }
        : {
            key: `notification-${item.notification.id}`,
            domId: `inbox-${item.notification.id}`,
            item,
          },
    ),
  );

export const buildBulkActions = (
  handleBulkArchive: BulkAction<number>["handler"],
): BulkAction<number>[] => [
  {
    key: "archive",
    label: "Archive",
    keyboardShortcut: [KeyCodes.E],
    handler: handleBulkArchive,
  },
  {
    key: "remind",
    label: "Set Reminder",
    keyboardShortcut: [KeyCodes.H],
    handler: (selectedNotifications) => {
      console.log("Setting reminders for:", selectedNotifications);
    },
  },
];

export const buildInboxQueryParams = (
  mode: string,
  params: { reply: string; audio: string },
): string => {
  switch (mode) {
    case "reply":
      return `&${params.reply}`;
    case "audio":
      return `&${params.audio}`;
    default:
      return "";
  }
};
