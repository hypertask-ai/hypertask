import { showMentionListAtom } from "@/store";
import { FileText } from "lucide-react";
import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { MentionNodeAttrs } from "@tiptap/extension-mention";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import { useRecoilState } from "@/lib/state";
import { mentionAttrsForItem, type MentionSuggestionItem } from "./mentionAttrs";
import {
  firstSelectableMentionIndex,
  nextSelectableMentionIndex,
  NON_SELECTABLE_MENTION_TYPES,
} from "./mentionNavigation";

export interface MentionSearchItem extends MentionSuggestionItem {
  uniqueIdentifier?: string;
  status?: string;
  count?: number;
}

export type MentionListProps = SuggestionProps<MentionSearchItem, MentionNodeAttrs>;

export type MentionListRef = {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
};

type TouchGesture = {
  x: number;
  y: number;
  moved: boolean;
};

const MentionList = forwardRef<MentionListRef, MentionListProps>((props, ref) => {
  const ignoreItems: readonly string[] = NON_SELECTABLE_MENTION_TYPES;
  const [selectedIndex, setSelectedIndex] = useState<number>(() =>
    firstSelectableMentionIndex(props.items ?? []),
  );
  const [___, setShowMentionList] = useRecoilState(showMentionListAtom);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [shouldHide, setShouldHide] = useState<boolean>(false);
  const touchGestureRef = useRef<TouchGesture | null>(null);

  const selectItem = (index: number): void => {
    const item = props.items[index];
    if (item && !ignoreItems.includes(item.type ?? "")) {
      props.command(mentionAttrsForItem(item));
    }
  };

  const scrollToIndex = (index: number): void => {
    document.getElementById(`mention-button-${index}`)?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
      inline: "center",
    });
  };

  const upHandler = (): void => {
    const nextIndex = nextSelectableMentionIndex(
      props.items,
      selectedIndex,
      -1,
    );
    if (nextIndex < 0) return;
    setSelectedIndex(nextIndex);
    scrollToIndex(nextIndex);
  };

  const downHandler = (): void => {
    const nextIndex = nextSelectableMentionIndex(
      props.items,
      selectedIndex,
      1,
    );
    if (nextIndex < 0) return;
    setSelectedIndex(nextIndex);
    scrollToIndex(nextIndex);
  };

  const enterHandler = (): void => selectItem(selectedIndex);
  const pointerSelectHandler = (
    event: React.PointerEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    if (event.pointerType !== "touch") selectItem(index);
  };
  const touchStartHandler = (event: React.TouchEvent<HTMLButtonElement>): void => {
    const touch = event.touches[0];
    touchGestureRef.current = touch
      ? { x: touch.clientX, y: touch.clientY, moved: false }
      : null;
  };
  const touchMoveHandler = (event: React.TouchEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    const gesture = touchGestureRef.current;
    const touch = event.touches[0];
    if (
      gesture &&
      touch &&
      (Math.abs(touch.clientX - gesture.x) > 8 ||
        Math.abs(touch.clientY - gesture.y) > 8)
    ) {
      gesture.moved = true;
    }
  };
  const touchSelectHandler = (event: React.TouchEvent<HTMLButtonElement>, index: number): void => {
    event.preventDefault();
    event.stopPropagation();
    const isTap = touchGestureRef.current?.moved === false;
    touchGestureRef.current = null;
    if (isTap) selectItem(index);
  };
  const touchCancelHandler = (): void => {
    touchGestureRef.current = null;
  };

  useEffect(() => {
    if(shouldHide) {
      setIsLoading(false)
      setShowMentionList(false)
      return;
    }
    const shouldHideMentionList = Array.isArray(props.items) &&
      props.items.length === 1 &&
      props.items[0]?.type === "hide" &&
      props.items[0]?.name === "hiding mention list";

    if (shouldHideMentionList) {
      setShouldHide(true);
      return;
    }

    setShowMentionList(true);

    const isMobile = typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches;
    const previousOverflow = typeof document !== "undefined" ? document.body.style.overflow : undefined;
    if (isMobile && typeof document !== "undefined") {
      document.body.style.overflow = "hidden";
    }

    if (!props.items || props.items.length === 0) {
      setIsLoading(true);
    } else {
      setIsLoading(false);
      setSelectedIndex(firstSelectableMentionIndex(props.items));
    }

    return () => {
      if (isMobile && typeof document !== "undefined") {
        document.body.style.overflow = previousOverflow || "";
      }
      setTimeout(() => setShowMentionList(false), 100);
    };
  }, [props.items, props.query, shouldHide]);

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }: SuggestionKeyDownProps): boolean => {
      if (shouldHide) {
        return false;
      }

      if (event.key === "ArrowUp") {
        upHandler();
        return true;
      }
      if (event.key === "ArrowDown") {
        downHandler();
        return true;
      }
      if (event.key === "Enter") {
        enterHandler();
        return true;
      }
      if (event.key === "Escape") {
        setShowMentionList(false);
        return true;
      }
      return false;
    },
  }));

  const hasItems = props.items?.length > 4;
  const noResults = hasItems && props.items[0]?.type === "no-results";
  if(shouldHide) return <></>;

  return (
    <div
      data-testid="rte-mention-list"
      style={{ WebkitOverflowScrolling: "touch" }}
      className="relative max-h-[min(18rem,calc(100dvh_-_24px))] w-[280px] overflow-y-auto overscroll-contain touch-pan-y touch-manipulation rounded-[4px] border-[1px] border-border-self-comment bg-mentionList p-1.5 text-content text-text-light-gray shadow-customshadow-1 scrollbar-none sm:w-[500px]"
      onWheel={(e) => e.stopPropagation()}
      onTouchMove={touchMoveHandler}
    >
      {isLoading ? (
        <div className="flex items-center gap-2 p-3">
          <div className="animate-spin rounded-full h-4 w-4 border-2 border-current border-t-transparent"></div>
          <span>Loading mentions...</span>
        </div>
      ) : hasItems && !noResults ? (
        props.items.map((item, index) => (
          <React.Fragment key={index}>
            {ignoreItems.includes(item?.type ?? "") && (item.count ?? 0) > 0 ? (
              <h1
                className="px-2 pb-1 pt-2 text-meta font-semibold text-white-black first:pt-1"
                id={`mention-button-${index}`}
              >
                {item.name}
              </h1>
            ) : (
              !ignoreItems.includes(item.type ?? "") && (
                <button
                  onMouseEnter={() => setSelectedIndex(index)}
                  className={`flex w-full items-center gap-[5px] rounded-[4px] border-0 px-2 py-1 text-left leading-[150%] ${
                    index === selectedIndex
                      ? "bg-[var(--bg-editor-mention-selected)]"
                      : ""
                  }`}
                  onPointerDown={(e) => pointerSelectHandler(e, index)}
                  onTouchStart={touchStartHandler}
                  onTouchEnd={(e) => touchSelectHandler(e, index)}
                  onTouchCancel={touchCancelHandler}
                  id={`mention-button-${index}`}
                >
                  {(item?.type === "name" || item?.type === "agent") && <span>{item?.name}</span>}
                  {item?.type === "task" && (
                    <div className="block space-x-1 gap-1">
                      <span className="text-icon-dark-gray whitespace-nowrap">
                        {item?.ticketNumber}
                      </span>
                      <span>{item?.name}</span>
                      {item?.status === "Archive" && (
                        <span className="text-white-black">(archived)</span>
                      )}
                    </div>
                  )}
                  {item?.type === "page" && (
                    <>
                      <FileText
                        className="h-4 w-4 shrink-0 text-icon-dark-gray"
                        aria-hidden="true"
                      />
                      <span className="truncate">{item?.name}</span>
                      {item?.ticketNumber && (
                        <span className="ml-auto pl-2 text-icon-dark-gray whitespace-nowrap">
                          {item?.ticketNumber}
                        </span>
                      )}
                    </>
                  )}
                  {item?.type === "project" && (
                    <div className="block space-x-1 gap-1">
                      {(item.uniqueIdentifier?.length ?? 0) > 0 && (
                        <span className="text-icon-dark-gray whitespace-nowrap">
                          {item.uniqueIdentifier}
                        </span>
                      )}
                      <span>{item.name}</span>
                    </div>
                  )}
                </button>
              )
            )}
          </React.Fragment>
        ))
      ) : (
        <div className="p-3 text-text-light-gray">No results found</div>
      )}
    </div>
  );
});

MentionList.displayName = "MentionList";

export default MentionList;
