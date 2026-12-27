"use client";
import { useFlag } from "@/hooks/useFlag";
import { useHydrated } from "@/hooks/General/useHydrated";
import { HTPR_10738_STEADY_TICKET_ROWS_FLAG } from "@/lib/flags/definitions/htpr-10738-steady-ticket-rows";
import { useThreadSettled } from "@/hooks/Task Detail/useThreadSettled";
import React, { useContext, useEffect, useMemo } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import DescriptionContainer from "./DescriptionContainer";
import DescriptionTopRow from "./DescriptionContainer/TopRow/DescriptionTopRow";
import DescriptionReactions from "./DescriptionContainer/BottomRow/DescriptionReactions";
import { useDescriptionAndCommentsContext } from "@/lib/contexts/TaskDetail/DescriptionProvider";
import UploadingDescriptionContainer from "./UploadingDescription/UploadingDescriptionContainer";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import DescriptionSubTask from "./DescriptionContainer/DescriptionSubTasks/DescriptionSubTasks";
import DescriptionPages, { LinkedPageList } from "./DescriptionContainer/DescriptionSubTasks/DescriptionPages";
import { holdPagesIntent, taskSurface } from "@/lib/pages/intents";
import { TaskPagesProvider } from "./DescriptionContainer/DescriptionSubTasks/TaskPagesContext";
import { IUploadingDescription } from "@/models/model";
import { CommentsProvider } from "@/lib/contexts/CommentsContext";
import CommentsContainer from "./CommentContainer/CommentsContainer";
import UploadingCommentsContainer from "./UploadingComment/UploadingCommentContainer";
import { SettledComposerSlot } from "./SettledComposerSlot";
import NewCommentComponent from "./CommentContainer/NewCommentComponent";
import AttachmentView from "@/components/Common/AttachmentsView";
import DescriptonBody from "./DescriptionContainer/DescriptonBody";
import { StaticDescriptionFrame } from "./DescriptionContainer/StaticDescriptionShell";
import { linkifyHtml } from "@/utils/helperFunctions/linkifyHtml";
import { TaskInfoLateDetails } from "../TaskInfoColumn/TaskInfo";
import PhoneTicketInfo from "../PhoneTicket/PhoneTicketInfo";
import type { ITaskInfoContainer } from "../TaskInfoColumn/taskInfoHelpers";
import { taskDetailSpacing } from "@/lib/configs/taskDetail.config";
import BaseCommentAndDescriptionContainer from "./BaseCommentAndDescriptionContainer";
import RichTextPersonHovercards from "@/components/Common/RichTextPersonHovercards";
import AgentRunActivityRow from "./AgentRunActivityRow";
import { useFirstPaintThread } from "./useFirstPaintThread";
import { TicketChatSessionsReminder } from "./TicketChatSessionsReminder";

const CommentAndDescriptionContainer = (props: ITaskInfoContainer) => {
  const {
    dynamicTopValue,
    showAssignModal,
    slugs,
    _parsedTask,
    sectionsForProjectTQ,
    toggleDueDate,
    toggleEstimateModal,
    toggleLabelModal,
    toggleMoveModal,
    toggleMoveToBoardModal,
    togglePriorityModal,
    estimate_,
    priority_,
    labelsFromTQ,
    moveTaskToNextColumn,
    removeRelationHandler,
    toggleModal,
    followers,
    updateWaitingOn,
    updateCycle,
  } = props;
  const _mbl = useContext(MobileViewContext);
  const { uploadingDescription, comments, stacked } =
    useDescriptionAndCommentsContext();
  const {
    currentTask,
    secondaryPanelsReady,
    cachedLayout,
    hasDraft,
    virtualizer,
    uploadingComments,
    listRef,
    virtualizeIndexes,
    showScrollToTop,
    draftsFromTQ,
    agentRunActivities,
    visibleFeedItems,
    allowPerks,
    descriptionStart,
    liveRowsPendingFor,
    newCommentsSnapshotReady,
    showLiveRows,
  } = useTaskContext();
  let ticketChatSessionsReminder: React.ReactNode = null;
  ticketChatSessionsReminder = secondaryPanelsReady !== false && currentTask
      ? <TicketChatSessionsReminder taskId={currentTask.id} />
      : null;
  const serverRowsShown = liveRowsPendingFor(descriptionStart === "server");

  const {
    taskInfoVirtualIndex,
    descriptionVirtualIndex,
    descriptionBottomVirtualIndex,
    commentsStartVirtualIndex,
    uploadingCommentsStartVirtualIndex,
    numberOfComments,
    numberOfUploadingComments,
  } = virtualizeIndexes;

  const hydrated = useHydrated();
  const liveRowsShown = hydrated && !serverRowsShown;
  useEffect(() => {
    if (serverRowsShown) showLiveRows();
  }, [serverRowsShown, showLiveRows]);
  const descriptionAuthor: DescriptionAuthor = {
    name: currentTask?.agent?.displayName ?? currentTask?.user?.displayName ?? "",
    pfp: currentTask?.agent?.photoURL ?? currentTask?.user?.photoURL ?? "",
    projectId: currentTask?.projectId,
    subject: currentTask?.agent
      ? { kind: "agent", id: currentTask.agent.id }
      : currentTask?.user
        ? { kind: "user", id: currentTask.user.id }
        : null,
  };
  const descriptionRow = { index: descriptionVirtualIndex, key: "description", start: 0 };
  const taskInfoRow = { index: taskInfoVirtualIndex, key: "task-info", start: 0 };
  const steadyRows = useFlag(HTPR_10738_STEADY_TICKET_ROWS_FLAG);
  const { ticketStart, threadRows, firstUnreadRowId } = useFirstPaintThread(steadyRows && serverRowsShown);
  const serverRenderedRows = [...(taskInfoVirtualIndex >= 0 ? [taskInfoRow] : []), descriptionRow, ...threadRows];
  const measuredItems = liveRowsShown ? virtualizer.getVirtualItems() : [];
  const pinnedLiveRow = !_mbl ? descriptionRow : (taskInfoVirtualIndex >= 0) ? taskInfoRow : null;
  const virtualItems = serverRowsShown
    ? serverRenderedRows
    : liveRowsShown && pinnedLiveRow && !measuredItems.some((item) => item.index === pinnedLiveRow.index)
      ? [pinnedLiveRow, ...measuredItems]
      : measuredItems;
  const naturalHeight = steadyRows && serverRowsShown;
  const measuredThreadHeight = !naturalHeight && (!cachedLayout || numberOfComments || numberOfUploadingComments)
    ? `${virtualizer.getTotalSize()}px`
    : undefined;
  const rowStaysInFlow = (index: number) =>
    (!_mbl && index === descriptionVirtualIndex) || (cachedLayout && index <= descriptionBottomVirtualIndex);
  const rowPlacement = (index: number, start: number): React.CSSProperties => {
    if (serverRowsShown || rowStaysInFlow(index)) return { position: "relative", display: "flow-root" };
    return { position: "absolute", transform: `translateY(${start}px)` };
  };
  const { settled: threadSettled, slotRef: composerSlotRef } = useThreadSettled(!cachedLayout && !_mbl, !serverRowsShown);


  const content = (
    <BaseCommentAndDescriptionContainer 
    ref={listRef}
    showScrollToTop={showScrollToTop}
    className={_mbl ? taskDetailSpacing.mobile.descriptionContainer : ""}
    >
      <RichTextPersonHovercards projectId={allowPerks ? currentTask?.projectId : undefined} />
      <div
        data-ticket-start={ticketStart}
        data-ticket-initial-scroll-ready={newCommentsSnapshotReady && !serverRowsShown}
        style={{
          height: _mbl ? measuredThreadHeight : undefined,
          minHeight: _mbl ? undefined : measuredThreadHeight,
          position: "relative",
          width: "100%",
          zIndex: 1,
        }}
        data-steady-reactions={"true"}
      >
        {virtualItems.map((vItem: { index: any; key: React.Key | null | undefined; start: any; }) => {
          let contentToRender = null;
          const currentItemIndex = vItem.index;
          let rowCommentId: string | undefined;

          if (currentItemIndex === taskInfoVirtualIndex && _mbl) {
            contentToRender = (
              <PhoneTicketInfo
                showAssignModal={showAssignModal}
                toggleModal={toggleModal}
                slugs={slugs}
                _parsedTask={_parsedTask}
                currentTask={currentTask!}
                estimate_={estimate_}
                priority_={priority_}
                labelsFromTQ={labelsFromTQ}
                removeRelationHandler={removeRelationHandler}
                toggleDueDate={toggleDueDate}
                toggleEstimateModal={toggleEstimateModal}
                toggleLabelModal={toggleLabelModal}
                toggleMoveModal={toggleMoveModal}
                toggleMoveToBoardModal={toggleMoveToBoardModal}
                togglePriorityModal={togglePriorityModal}
                dynamicTopValue={dynamicTopValue}
                sectionsForProjectTQ={sectionsForProjectTQ}
                moveTaskToNextColumn={moveTaskToNextColumn}
                followers={followers}
                updateWaitingOn={updateWaitingOn}
                updateCycle={updateCycle}
              />
            );
          } else if (currentItemIndex === descriptionVirtualIndex) {
            contentToRender = serverRowsShown ? (
              <ServerRenderedDescription {...descriptionAuthor} />
            ) : (
              <Description
                {...descriptionAuthor}
                isUploadingDescription={uploadingDescription}
                hasDraft={hasDraft}
                draftsFromTQ={draftsFromTQ}
                reactions={(
                  <div data-task-reactions-slot className="flow-root min-h-[38px]">
                    <DescriptionReactions />
                  </div>
                )}
              />
            );
          } else if (currentItemIndex === descriptionBottomVirtualIndex) {
            contentToRender = (
              <>
                <div id="bottom-description" className="h-0" />
                {ticketChatSessionsReminder}
              </>
            );
          } else if (
            currentItemIndex >= commentsStartVirtualIndex &&
            currentItemIndex < commentsStartVirtualIndex + numberOfComments
          ) {
            const visiblePosition = currentItemIndex - commentsStartVirtualIndex;
            const feedItem = visibleFeedItems[visiblePosition];
            if (feedItem?.kind === "comment") {
              const commentIndex = feedItem.commentIndex;
              const comment = comments[commentIndex];
              if (comment) {
                rowCommentId = comment.id;
                contentToRender = (
                  <CommentsProvider
                    comment={comment}
                    i={commentIndex}
                    isStacked={stacked[commentIndex]}
                  >
                    <CommentsContainer />
                  </CommentsProvider>
                );
              }
            } else if (feedItem?.kind === "agent-activity") {
              const activity = agentRunActivities[feedItem.activityIndex];
              if (activity && activity.type !== "response" && currentTask) {
                contentToRender = (
                  <AgentRunActivityRow activity={activity} taskId={currentTask.id} />
                );
              }
            }
          } else if (
            currentItemIndex >= uploadingCommentsStartVirtualIndex &&
            currentItemIndex <
              uploadingCommentsStartVirtualIndex + numberOfUploadingComments
          ) {
            const uploadingCommentIndex =
              currentItemIndex - uploadingCommentsStartVirtualIndex;
            const uploadingComment = uploadingComments[uploadingCommentIndex];
            if (uploadingComment) {
              contentToRender = (
                <UploadingCommentsContainer index={uploadingCommentIndex} />
              );
            }
          }

          if (!contentToRender) {
            return null;
          }

          return (
            <div
              key={vItem.key}
              data-index={vItem.index}
              data-ticket-first-unread={vItem.key === firstUnreadRowId || undefined}
              data-ticket-comment={rowCommentId}
              ref={virtualizer.measureElement}
              style={{
                ...rowPlacement(currentItemIndex, vItem.start),
                top: 0,
                left: 0,
                width: "100%",
                zIndex: 2000 - vItem.index,
              }}
            >
              {contentToRender}
            </div>
          );
        })}
      </div>
      {!cachedLayout && !_mbl && secondaryPanelsReady !== false && (
        <SettledComposerSlot settled={threadSettled} inPlace={threadRows.length > 0} slotRef={composerSlotRef}><NewCommentComponent /></SettledComposerSlot>
      )}
      {cachedLayout && !_mbl && ((secondaryPanelsReady !== false && <NewCommentComponent />))}
      {cachedLayout && !uploadingDescription && !hasDraft && <DescriptionPages />}
      {cachedLayout && _mbl && currentTask && (
        <TaskInfoLateDetails currentTask={currentTask} removeRelationHandler={removeRelationHandler} />
      )}
      {!_mbl && (
        <div aria-hidden className="shrink-0 @sm:h-6 @lg:h-16 @xl:h-48" />
      )}
    </BaseCommentAndDescriptionContainer>
  );
  return cachedLayout || steadyRows ? <TaskPagesProvider>{content}</TaskPagesProvider> : content;
};

type DescriptionAuthor = {
  name: string;
  pfp: string;
  projectId?: number;
  subject: import("@/models/personHovercard").PersonHovercardSubject | null;
};

const ServerRenderedDescription = (author: DescriptionAuthor) => {
  const steadyRows = useFlag(HTPR_10738_STEADY_TICKET_ROWS_FLAG);
  const isMbl = useContext(MobileViewContext);
  const { setCarousalItems, currentTask } = useTaskContext();
  const { description, descriptionAttachments } = useDescriptionAndCommentsContext();
  const html = useMemo(() => (description ? linkifyHtml(description) : ""), [description]);
  return (
    <DescriptionContainer>
      <DescriptionTopRow {...author} />
      <StaticDescriptionFrame html={html} isMbl={!!isMbl} />
      {steadyRows && (
        <>
          <AttachmentView active={false} attachments={descriptionAttachments} setCarousalItems={setCarousalItems} compact={false} />
          <div data-task-reactions-slot className="flow-root min-h-[38px]">
            <DescriptionReactions />
          </div>
          <DescriptionSubTask />
          <LinkedPageList onLinkPage={() => currentTask && holdPagesIntent("link", taskSurface(currentTask))} />
        </>
      )}
    </DescriptionContainer>
  );
};

const Description = ({
  name,
  pfp,
  isUploadingDescription,
  draftsFromTQ,
  hasDraft,
  projectId,
  subject,
  reactions,
}: {
  name: string;
  pfp: string;
  isUploadingDescription: IUploadingDescription | undefined;
  draftsFromTQ: any;
  hasDraft: boolean;
  projectId?: number;
  subject: import("@/models/personHovercard").PersonHovercardSubject | null;
  reactions: React.ReactNode;
}) => {
  const { cachedLayout } = useTaskContext();
  const steadyRows = useFlag(HTPR_10738_STEADY_TICKET_ROWS_FLAG);
  return (
    <>
      <DescriptionContainer>
        <DescriptionTopRow
          name={name}
          pfp={pfp}
          projectId={projectId}
          subject={subject}
          isUploadingDescription={isUploadingDescription}
        />
        <DescriptonBody draftTQ={draftsFromTQ} />
        {isUploadingDescription && <UploadingDescriptionContainer />}
        {reactions}
        {isUploadingDescription || hasDraft ? null : cachedLayout ? (
          <DescriptionSubTask />
        ) : steadyRows ? (
          <>
            <DescriptionSubTask />
            <DescriptionPages />
          </>
        ) : (
          <TaskPagesProvider>
            <DescriptionSubTask />
            <DescriptionPages />
          </TaskPagesProvider>
        )}
      </DescriptionContainer>
    </>
  );
};

export default CommentAndDescriptionContainer;
