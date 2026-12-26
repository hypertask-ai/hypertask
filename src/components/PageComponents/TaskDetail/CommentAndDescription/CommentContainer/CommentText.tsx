import useSaveContent from "@/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent";
import { useCommentsContext } from "@/lib/contexts/CommentsContext";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useRecoilState } from "@/lib/state";
import { currentUserAtom } from "@/store";
import styles from "@/styles/tiptap.module.scss";
import dynamic from "next/dynamic";
import { Suspense, useContext } from "react";
import CollapsedCommentPreview from "./CollapsedCommentPreview";
import InnerHTMLComment from "./InnerHTMLComment";

const Tiptap = dynamic(() => import("@/components/RTE/TipTapTaskDetail"));

const CommentText = () => {
  const { redirectAPI } = useSaveContent();
  const { comment, isStacked, i } = useCommentsContext();
  const [currentUser] = useRecoilState(currentUserAtom);
  const isMobile = useContext(MobileViewContext);
  const {
    editState,
    currentId,
    allowPerks,
    editMode,
    setCarousalItems,
  } = useTaskContext();
  const isEditing = editState === i;
  const isCollapsed = isStacked && !isEditing;

  if (isCollapsed) {
    if (!isMobile) return <CollapsedCommentPreview />;

    return (
      <InnerHTMLComment
        isStacked
        stackedStyle={styles.stackedComment}
        commentText={comment.text}
        summary={comment.summary}
        id={`comment-${comment.id}-input`}
        commentCreator={comment.creator}
        attachmentsFromParent={comment.attachments}
        setCarousalItems={setCarousalItems}
      />
    );
  }

  const writtenText = (
    <InnerHTMLComment
      commentCreator={comment.creator}
      stackedStyle={styles.unstacked_grid_row2}
      commentText={comment.text}
      summary={comment.summary}
      id={`comment-${comment.id}-input`}
      attachmentsFromParent={comment.attachments}
      setCarousalItems={setCarousalItems}
    />
  );

  if (isEditing) {
    return (
      <Suspense fallback={writtenText}>
        <Tiptap
          allowPerks={allowPerks}
          carouselAttachments={comment.attachments}
          attachments={isMobile && isEditing ? comment.attachments : undefined}
          handleSave={redirectAPI}
          mode="read-edit-comments"
          allowEdit
          shouldTriggerAiTaskWriter={editMode === "edit-comment-ai"}
          isMbl={isMobile}
          commentId={comment.id}
          creatorname={currentUser?.displayName}
          isSelected={currentId === `comment-${i}-input`}
          id={`comment-${i}`}
          customPlaceholder="Comment"
          defaultContent={comment.text}
          className1="mobile_comment_editor"
        />
      </Suspense>
    );
  }

  return writtenText;
};

export default CommentText;
