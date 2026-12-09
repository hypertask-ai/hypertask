"use client";

import type { ReactNode } from "react";
import { useInboxZeroStyling } from "@/hooks/Inbox/useInboxZeroStyling";
import type { InboxTabMeta } from "@/utils/helperFunctions/helperFunctions";
import { Circle } from "lucide-react";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9830_TABULAR_CHROME_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9830-tabular-chrome-stability";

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
  const { classes } = useInboxZeroStyling();
  const tabularCount = useFlag(HTPR_9830_TABULAR_CHROME_STABILITY_FLAG);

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
                        text-content flex shrink-0 gap-1 border-0 bg-transparent p-0 text-left
                        focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary`}
        onClick={onClick}
      >
        <div
          className={`flex items-baseline gap-1 ${
            isSelected
              ? `font-semibold ${classes.textPrimary}`
              : "font-normal text-text-light-gray"
          }`}
        >
          <span className="footer_tags">{tab.project}</span>

          {tab.length > 0 && (
            <p
              className={`font-normal footer_tags text-micro ${classes.textSecondary}${tabularCount ? " tabular-nums" : ""}`}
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
