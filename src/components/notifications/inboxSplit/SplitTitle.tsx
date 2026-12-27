"use client";

import type { ReactNode } from "react";
import { useInboxZeroStyling } from "@/hooks/Inbox/useInboxZeroStyling";
import type { InboxTabMeta } from "@/utils/helperFunctions/helperFunctions";
import { Circle } from "lucide-react";

type SplitTitleTab = Pick<
  InboxTabMeta,
  "idx" | "project" | "length" | "hasUnseen"
> & {
  projectId?: number | null;
};

const SplitTitle = ({
  tab,
  isSelected,
  onClick,
  showUnseenIndicator = true,
  trailingAction,
}: {
  tab: SplitTitleTab;
  isSelected: boolean;
  onClick: () => void;
  showUnseenIndicator?: boolean;
  trailingAction?: ReactNode;
}) => {
  const { isInboxZero, classes } = useInboxZeroStyling();

  const showUnreadDot = showUnseenIndicator && !tab.hasUnseen;

  return (
    <>
      <button
        type="button"
        aria-pressed={isSelected}
        className={`cursor-pointer relative group @md:h-8
                        justify-start
                        whitespace-nowrap footer_tags_main items-center
                        @md:pr-[10px] @lg:pr-[15px]
                        text-content flex shrink-0 gap-1 border-0 bg-transparent text-left
                        focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary`}
        onClick={onClick}
      >
        <div
          className={`flex items-baseline gap-1 ${
            isSelected
              ? `font-semibold ${classes.textPrimary}`
              : `font-normal ${isInboxZero ? classes.textMuted : "text-text-light-gray"}`
          }`}
        >
          <span className="footer_tags">{tab.project}</span>

          {tab.length > 0 && (
            <p
              className={`font-normal footer_tags text-micro ${classes.textSecondary}${" tabular-nums"}`}
            >
              {tab.length}
            </p>
          )}
        </div>

        <Circle
          size={7}
          aria-hidden="true"
          className={`fill-current ${
            showUnreadDot ? "text-view-control-active" : "hidden"
          }  w-new-notification`}
          strokeWidth={1.75}
          fill="currentColor"
        />
        {showUnreadDot && <span className="sr-only">Unread</span>}
      </button>
      {trailingAction}
    </>
  );
};

export default SplitTitle;
