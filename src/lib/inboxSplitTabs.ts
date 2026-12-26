export type EmptyInboxTabGate = {
  enabled: boolean;
  isInboxZero: boolean;
  splitLengths: readonly number[];
  unsavedCommentDrafts: number;
};

export const hidesInboxZeroSplitTabs = ({
  enabled,
  isInboxZero,
  splitLengths,
  unsavedCommentDrafts,
}: EmptyInboxTabGate): boolean =>
  enabled
  && isInboxZero
  && splitLengths.length > 0
  && splitLengths.every((length) => length === 0)
  && unsavedCommentDrafts === 0;

export type InboxSplitBarState = {
  isInboxZero: boolean;
  contentGap: boolean;
  listScrolled: boolean;
};

export const inboxSplitBarSurface = ({
  isInboxZero,
  contentGap,
  listScrolled,
}: InboxSplitBarState): string => {
  if (isInboxZero) return "bg-transparent";
  const background = contentGap ? "bg-taskDetailPage" : "bg-containerBackground";
  return listScrolled
    ? `${background} shadow-[0_1px_0_0_var(--border-light-gray-thin)]`
    : background;
};

export const inboxSplitScrollButtonSurface = (isInboxZero: boolean): string =>
  isInboxZero
    ? "border-white/20 bg-white/10 text-white backdrop-blur-sm"
    : "border-border-light-gray-thin bg-containerBackground text-text-light-gray";

export const inboxSplitGearColor = (isInboxZero: boolean): string =>
  isInboxZero ? "text-white/80 hover:text-white" : "text-text-light-gray";
