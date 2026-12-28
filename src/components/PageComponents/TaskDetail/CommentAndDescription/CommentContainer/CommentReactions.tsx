import type { CommentId } from "@/lib/ids";
import styles from "@/styles/tiptap.module.scss";
import { useCommentsContext } from "@/lib/contexts/CommentsContext";
import EmojiComponent from "./EmojiComponent";
import { useTicketViewer } from "@/hooks/Task Detail/useTicketViewer";
import { useContext, useEffect, useRef, useState } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { SmilePlus, ThumbsUp } from "lucide-react";
import { thumbsUpEmoji } from "@/lib/constants/constants";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { useDescriptionAndCommentsContext } from "@/lib/contexts/TaskDetail/DescriptionProvider";
import { debounce } from "@/utils/helperFunctions/helperFunctions";
import { LazyEmojiPicker, preloadEmojiResources } from "@/utils/emojiLoader";
import CommentEmojiTooltip from "./CommentEmojiTooltip";
import MobileEmojiReactionSheet from "../Common/MobileEmojiReactionSheet";
import { createPortal } from "react-dom";
import { getFixedOverlayPosition } from "@/lib/emojiPickerPosition";

const CommentReactions = () => {
  const {
    comment,
    emojiClickHandler,
    handleClickOutside,
    i,
    emojiFinder,
    emojiTrigger2,
  } = useCommentsContext();
  const { showEmojiPickerAtComment, toggleEmojiPicker } =
    useDescriptionAndCommentsContext();
  const _mbl = useContext(MobileViewContext);
  const { editState, parsedTask: parsed_task, editMode } = useTaskContext();
  const pickerRef = useRef<HTMLDivElement>(null);

  const currentUser = useTicketViewer();
  const hasLiked = comment?.reactions?.some(
    (r) =>
      r.unified === "1f44d" && r.users?.some((u) => u.id === currentUser?.id)
  );

  const [showHere, setShowHere] = useState<boolean>(false);
  const [isHovered, setIsHovered] = useState(false);
  const localClickOutside = (event: any) => {
    setShowHere(false);
    handleClickOutside(event);
  };
  useEffect(() => {
    if (isHovered) {
      const timer = setTimeout(() => {
        preloadEmojiResources();
      }, 200);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [isHovered]);

  const [pickerPosition, setPickerPosition] = useState({ top: 0, left: 0 });
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const element = document.getElementById("portal-root");
    setPortalRoot(element);
  }, []);

  const calculatePickerPosition = () => {
    if (emojiTrigger2.current) {
      const rect = emojiTrigger2.current.getBoundingClientRect();
      setPickerPosition(
        getFixedOverlayPosition(rect, {
          height: _mbl ? 250 : 370,
          width: 300,
          viewportHeight: window.innerHeight,
          viewportWidth: window.innerWidth,
        }),
      );
    }
  };

  useEffect(() => {
    if (_mbl) return;

    const debouncedUpdatePosition = debounce(calculatePickerPosition, 100);
    const onScroll = () => debouncedUpdatePosition();

    window.addEventListener("resize", debouncedUpdatePosition);
    window.addEventListener("scroll", onScroll, true);

    return () => {
      window.removeEventListener("resize", debouncedUpdatePosition);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [_mbl]);

  useEffect(() => {
    if (_mbl) return;
    if (
      showEmojiPickerAtComment?.show &&
      showEmojiPickerAtComment?.commentId === i
    ) {
      setTimeout(() => {
        calculatePickerPosition();
      }, 100);
    }
  }, [showEmojiPickerAtComment?.show, showEmojiPickerAtComment?.commentId, i, _mbl]);

  if (_mbl) {
    if (editState === i) return <></>;
    return (
      <div
        data-task-detail-actions
        className={`flex items-center gap-1 flex-wrap ${styles.unstacked_grid_row3}`}
      >
        {comment?.reactions?.map(
          (reaction, index) => (
            <>
              <EmojiComponent
                commentId={parseInt(comment.id) as CommentId}
                currentUser={currentUser}
                initialCount={reaction.count}
                reaction={reaction}
                emojiClickHandler={debounce(emojiClickHandler, 10)}
                emojiFinder={emojiFinder}
              />
            </>
          )


        )}
        <div
          className="relative flex items-center gap-1"
          ref={emojiTrigger2}
        >
          {!hasLiked && (
            <ThumbsUp size={14}
              className="cursor-pointer text-white-black rounded-lg"
              onClick={() =>
                emojiClickHandler(
                  thumbsUpEmoji,
                  undefined,
                  parseInt(comment.id) as CommentId
                )
              }
             strokeWidth={1.75}/>
          )}
          <SmilePlus size={14}
            className={`cursor-pointer text-white-black  ml-1 rounded-lg`}
            onClick={() => toggleEmojiPicker(i)}
           strokeWidth={1.75}/>
          {showEmojiPickerAtComment?.show &&
            showEmojiPickerAtComment?.commentId === i && (
              <MobileEmojiReactionSheet
                onEmojiSelect={debounce(emojiClickHandler, 10)}
                onClose={() => handleClickOutside(undefined)}
              />
            )}
        </div>
      </div>
    );
  }

  else if (comment?.reactions && comment?.reactions?.length > 0)
    return (
      <div
        data-task-detail-actions
        className={`flex items-baseline gap-1 mr-1 ${styles.unstacked_grid_row3}`}
      >
        {comment?.reactions?.map(
          (reaction, index) => (
            <>
              <EmojiComponent
                commentId={parseInt(comment.id) as CommentId}
                currentUser={currentUser}
                initialCount={reaction.count}
                reaction={reaction}
                emojiClickHandler={debounce(emojiClickHandler, 10)}
                emojiFinder={emojiFinder}
              />
            </>
          )


        )}
        {comment?.reactions && comment?.reactions?.length > 0 && (
          <div
            className="relative group flex items-center gap-1"
            ref={emojiTrigger2}
          >
            {!hasLiked && (
              <ThumbsUp size={14}
                className="cursor-pointer text-white-black rounded-lg"
                onClick={() =>
                  emojiClickHandler(
                    thumbsUpEmoji,
                    undefined,
                    parseInt(comment.id) as CommentId
                  )
                }
               strokeWidth={1.75}/>
            )}
            <SmilePlus size={14}
              className="cursor-pointer text-white-black ml-1 rounded-lg  "
              onClick={() => {
                setShowHere((prev) => !prev);
                calculatePickerPosition();
              }}
              onMouseEnter={() => setIsHovered(true)}
              onMouseLeave={() => setIsHovered(false)}
             strokeWidth={1.75}/>
            {showHere &&
              portalRoot &&
              createPortal(
                <div
                  className="emoji-picker-portal-container"
                  style={{
                    position: "fixed",
                    top: pickerPosition.top,
                    left: pickerPosition.left,
                    zIndex: 9999,
                  }}
                >
                  <div className={`absolute left-0 z-50`} ref={pickerRef}>
                    <LazyEmojiPicker
                      onClickOutside={localClickOutside}
                      perLine={7}
                      showPreview={false}
                      previewPosition={"none"}
                      emojiSize={14}
                      enableFrequentEmojiSort={true}
                      showCloseButton={false}
                      autoFocus={true}
                      onEmojiSelect={debounce(emojiClickHandler, 10)}
                    />
                  </div>
                </div>,
                portalRoot
              )}
            {isHovered && <CommentEmojiTooltip anchorElement={emojiTrigger2.current} />}
          </div>
        )}
      </div>
    );
  else return <></>;
};

export default CommentReactions;
