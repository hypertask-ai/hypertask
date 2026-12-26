import { useCommentsContext } from "@/lib/contexts/CommentsContext";
import styles from "@/styles/tiptap.module.scss";
import RelativeTime from "@/components/Common/RelativeTime";
import { useContext, useMemo, useState } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import TimeTooltip from "@/components/Common/TimeTooltip";
import { useDescriptionAndCommentsContext } from "@/lib/contexts/TaskDetail/DescriptionProvider";
import EmojiOptionsComp from "./EmojiOptionsComp";
import Tooltip from "@/components/Common/Tooltip";
import { cn } from "@/utils/undoActions/helperFuncs";
import ReplyToComment from "./CommentOptions/ReplyToComment";
import { useRecoilState } from "@/lib/state";
import { useTicketViewer } from "@/hooks/Task Detail/useTicketViewer";
import { showCommandsAtom } from "@/store";
import { CommandMode } from "@/models/enums";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { MoreHorizontal, ThumbsUp } from "lucide-react";
import { thumbsUpEmoji } from "@/lib/constants/constants";
import CommandDoorButton from "@/components/Common/CommandDoorButton";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";

export const CommentOptions = ({
  isCurrentUserCreator,
}: {
  isCurrentUserCreator: boolean;
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const [isThumbsHovered, setIsThumbsHovered] = useState(false);
  const isApple = useDeviceContext();
  const [_, setShowCommands] = useRecoilState(showCommandsAtom);
  const currentUser = useTicketViewer();
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);
  const className = useMemo(
    () =>
      "cursor-pointer relative group transition-opacity ease-in-out duration-100 rounded-lg [.ht-square-corners_&]:rounded-[4px] xs:mb-[5px] sm:mb-0",
    []
  );

  const {
    comment,
    i,
    isStacked,
    emojiClickHandler,
    handleClickOutside,
    emojiTrigger,
  } = useCommentsContext();
  const {
    showEmojiPickerAtComment,
    toggleEmojiPicker,
    replyToCommentHandler,
  } = useDescriptionAndCommentsContext();
  const hasLiked = comment?.reactions?.some(
    (r) =>
      r.unified === "1f44d" && r.users?.some((u) => u.id === currentUser?.id)
  );

  return (
    <>
      <div data-task-detail-actions className={`flex items-center gap-2 ${styles.unstacked_grid_row1}`}>
        <ReplyToComment
          currentIndex={i}
          onClickHandler={replyToCommentHandler}
        />

        <EmojiOptionsComp
          handleClickOutside={handleClickOutside}
          emojiClickHandler={emojiClickHandler}
          toggleEmojiPicker={toggleEmojiPicker}
          i={i}
          showEmojiPickerAtComment={
            showEmojiPickerAtComment?.show &&
            showEmojiPickerAtComment?.commentId === i
          }
          emojiTrigger={emojiTrigger}
        />

        {!hasLiked && (
          <div
            className={cn(
              className,
              " text-icon-dark-gray text-content  hover:text-white-black w-[16px] h-fit  cursor-pointer text-content"
            )}
            onMouseEnter={() => setIsThumbsHovered(true)}
            onMouseLeave={() => setIsThumbsHovered(false)}
          >
            <ThumbsUp size={14}
              className="scale-0 group-hover:scale-100"
              onClick={(e: any) => {
                e.stopPropagation();
                emojiClickHandler(
                  thumbsUpEmoji,
                  undefined,
                  parseInt(comment.id.toString())
                );
              }}
             strokeWidth={1.75}/>
            {isThumbsHovered && (
              <Tooltip
                left={0}
                bottom={-45}
                text="Fast Like"
                keyCombination={["L"]}
              />
            )}
          </div>
        )}

        {lightningDoorEnabled ? (
          <div className="relative -my-1 flex h-6 w-6 items-center justify-center">
            <CommandDoorButton
              variant="item"
              ariaLabel="Comment commands"
              hiddenUntilHover
              className="text-icon-dark-gray hover:text-white-black"
              tooltipLeft={-235}
              tooltipBottom={-45}
              onClick={() =>
                setShowCommands({
                  show: true,
                  mode: CommandMode.Command,
                  commentIndex: i,
                })
              }
            />
          </div>
        ) : null}
        {!lightningDoorEnabled && (
        <div
          className={cn(
            className,
            " text-icon-dark-gray group/options text-content  hover:text-white-black w-[16px] h-fit  cursor-pointer text-content"
          )}
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
        >
          <MoreHorizontal
            size={14}
            strokeWidth={1.75}
            className="scale-0 group-hover:scale-100"
            onClick={() =>
              setShowCommands({
                show: true,
                mode: CommandMode.Command,
                commentIndex: i,
              })
            }
          />
          {isHovered && (
            <Tooltip
              left={-235}
              bottom={-45}
              text="Hypertask Command"
              keyCombination={[`${!isApple ? "CTRL" : "CMD"}`, "K"]}
            />
          )}
        </div>
        )}
        <CreatedAtCard stacked={isStacked} createdAt={comment.createdAt} />
      </div>
    </>
  );
};

export const CreatedAtCard = ({
  createdAt,
  stacked,
}: {
  stacked: boolean;
  createdAt: string;
}) => {
  const _mbl = useContext(MobileViewContext);
  const date = new Date(createdAt);
  const [isHovered, setIsHovered] = useState(false);

  return (
    <span
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`${
        stacked && !_mbl ? "text-content" : "text-meta"
      } whitespace-nowrap text-[#8E9093] relative group`}
    >
      <RelativeTime date={createdAt} />
      {isHovered && <TimeTooltip time={date} left={55} bottom={-5} />}
    </span>
  );
};
