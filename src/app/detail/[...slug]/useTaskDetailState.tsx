import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
import { getTaskShareLink } from "@/utils/api/Task Detail";
import { IUser } from "@/models/model";
import { currentProjectAtom, taskDetailNonEssentialReadyAtom } from "@/store";

import { useEffect, useMemo, useRef, useState } from "react";

import { useRecoilState } from "@/lib/state";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";

import { useGetPriorityForTask } from "@/hooks/MultiPages/useGetPriorityForTask";
import { useGetEstimateForTask } from "@/hooks/MultiPages/useGetEstimateForTask";
import { useGetAllTaskLabels } from "@/hooks/MultiPages/useGetAllTaskLabels";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9890_TASK_DETAIL_LAYOUT_STABILITY_FLAG } from "@/lib/flags/keys";
import { useUndoContext } from "@/hooks/General/useUndo";
import UpdateKanban from "@/hooks/MultiPages/useUpdateTaskInBoards";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import useArchiveAndNavigate from "@/hooks/Task Detail/useArchiveAndNavigate";
import { useTaskTime } from "@/hooks/Task Detail/useTimeTracking";
import useSetStickyHeight from "@/hooks/Task Detail/useSetStickyHeight";
import { useFollowersContext } from "@/lib/contexts/TaskDetail/FollowersProvider";
import useHypertasksNavigate from "@/hooks/MultiPages/Route/useHypertasksNavigate";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import useUpdateSubtask from "@/hooks/Task Detail/useUpdateSubtask";
import useCopyURL from "@/hooks/General/useCopyURL";
import { usePreventFigmaReload } from "@/hooks/Task Detail/usePreventEmbedReload";
import { useGetTaskShareLinks } from "@/hooks/Task Detail/useGetShareLinks";
import { useTaskRelations } from "@/hooks/Task Detail/useTaskRelations";
import { useGetSectionsMoveTask } from "@/hooks/MultiPages/useGetSectionsMoveTask";
import { createTaskDetailInitialScrollGuard } from "@/lib/taskDetailInitialScroll";
import { markTaskDetailPhase, TASK_DETAIL_COMP_MOUNT_MARK, TASK_DETAIL_SUSPENSE_COMMIT_MARK } from "@/lib/analytics/taskDetailPhaseTimings";
import { useAuth } from "@/hooks/General/useAuth";
import { cachedTaskDetailKey } from "@/lib/navigation/cachedTaskDetail";

export interface TaskDetailProps {
  isMobile: boolean;
  _slugs: string[];
  allowPerks: boolean;
  _currentUser: IUser;
  embedded?: boolean;
}
export function useTaskDetailState({
  _slugs,
  _currentUser,
  embedded = false,
}: TaskDetailProps) {
  const currentUser = _currentUser;
  const suspenseCommitMarkedRef = useRef(false);
  if (!suspenseCommitMarkedRef.current) {
    suspenseCommitMarkedRef.current = true;
    markTaskDetailPhase(TASK_DETAIL_SUSPENSE_COMMIT_MARK);
  }
  useEffect(() => {
    markTaskDetailPhase(TASK_DETAIL_COMP_MOUNT_MARK);
  }, []);
  const queryClient = useQueryClient();
  const { undoData, undoAction } = useUndoContext();
  const [currentProject, setCurrentProject] =
    useRecoilState(currentProjectAtom);
  const [nonEssentialReady, setNonEssentialReady] = useRecoilState(
    taskDetailNonEssentialReadyAtom
  );

  const {
    parsedTask: _currentTask,
    currentId,
    setCurrentTask,
    currentTask,
    editMode,
    setEditMode,
    requestDescriptionFocus,
    setEditState,
    focusOn,
    editModeCheck,
    onGoback,
    setIsSummaryExpand,
    isSummaryExpanded,
    refocusAndOpenTaskWriter,
    scrollSetting,
    showSubtaskLinkingModal,
    toggleSubtaskLinkingModal,
    showCommentDeleteModal,
    setShowCommentDeleteModal,
    showTaskDeleteModal,
    setShowTaskDeleteModal,
    setShowTaskOptionsModal,
    showRemoveSubtaskModal,
    setShowRemoveSubtaskModal,
    handlePinComment,
    handleStarTask,
    createContextOptionsForHTC,
    setShowRemindMeModal,
    editCommentHandler,
    replyToCommentHandler,
    toggleEmojiPicker,
    isRecording,
    scrollVirtualize,
    comments,
    setComments,
    carousalItems,
    setCarousalItems,
    defaultCommentFocus,
    showRemindMeModal,
    toggleHistory,
    newCommentIds,
    newCommentsSnapshotReady,
    virtualizer,
    visibleCommentIndices,
    virtualizeIndexes,
    scrollElementRef,
  } = useTaskContext();
  const _parsedTask = useMemo(() => JSON.parse(_currentTask), [_currentTask]);
  const { authenticatedUserId } = useAuth();
  useEffect(() => {
    if (embedded || authenticatedUserId !== currentUser?.id || !(_parsedTask.id > 0)) return;
    const key = cachedTaskDetailKey(currentUser.id, _parsedTask.id);
    if (!queryClient.getQueryState(key)) queryClient.setQueryData(key, _parsedTask);
  }, [embedded, authenticatedUserId, currentUser?.id, _parsedTask, queryClient]);
  const { markAsDone, navigateToNextTask, navigateToPreviousTask } =
    useArchiveAndNavigate();
  const { callBackHandlerRemoveParent } = useUpdateSubtask();
  const { dynamicTopValue, dynamicElementRef, setStickyElementHeight } = useSetStickyHeight();
  const {
    followers,
    prefix: followerKeyPrefix,
    PostFollower,
  } = useFollowersContext();
  const { onWindowFocus } = usePreventFigmaReload();

  const { navigate } = useHypertasksNavigate();
  const searchParams = useSearchParams();
  const lastGPress = useRef<number | null>(null);
  const hasScrolledToUnreadRef = useRef(false);
  const readinessTaskRef = useRef("");
  const hasBottomScrolledRef = useRef(false);
  const bottomScrollCancelRef = useRef<null | (() => void)>(null);
  const initialScrollGuard = useMemo(
    () =>
      createTaskDetailInitialScrollGuard(() => {
        bottomScrollCancelRef.current?.();
        bottomScrollCancelRef.current = null;
      }),
    []
  );
  const initialScrollGenerationRef = useRef(0);
  const lastM_APress = useRef<number | null>(null);
  const [movingItem, setMovingItem] = useState(false);
  const currentItemInTasksPlaylist = {
    projectId: parseInt(_parsedTask.projectId),
    uniqueIndex: _parsedTask.uniqueIndex,
  };

  const {
    updateTaskInCache,
    moveItem,
    removeFromListWithStatus,
    getProjectIdxAndAllData,
  } = UpdateKanban();
  const {
    copyTaskURL,
    copyTaskFormattedURL,
    copySharedTaskFormattedURL: copySharedFormatted,
    copySharedTaskURL: copyShared,
    copyTitleAndTicketNumber,
    copyTicketNumber,
  } = useCopyURL();

  const { removeRelation } = useTaskRelations();
  const router = useRouter();

  const { data: sectionsForProjectTQ = [] } = useGetSectionsMoveTask(
    [taskDetailConfig.queryKeys.moveTaskModal, currentProject?.id],
    currentProject?.id!,
    undefined,
    nonEssentialReady
  );
  const { data: priorityForTaskTQ } = useGetPriorityForTask(
    [taskDetailConfig.queryKeys.priority, _parsedTask.id],
    _parsedTask.id,
    _parsedTask?.priority
  );
  const { data: estimateForTaskTQ } = useGetEstimateForTask(
    [taskDetailConfig.queryKeys.estimate, _parsedTask.id],
    _parsedTask.id,
    _parsedTask?.estimate
  );
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  const { data: sharedLink } = useGetTaskShareLinks(
    _parsedTask.id,
    _parsedTask.projectId,
    currentUser?.id!,
    undefined,
    nonEssentialReady && !dedupe
  );
  const resolveShareId = async (sharedId: string) => {
    if (!dedupe) return sharedId;
    try {
      const link = await queryClient.fetchQuery({
        queryKey: ["task-share-links", _parsedTask.id, currentUser?.id, _parsedTask.projectId],
        queryFn: () => getTaskShareLink(_parsedTask.id, _parsedTask.projectId, currentUser?.id!),
        staleTime: 5 * 60 * 1000,
      });
      return link?.id ?? "";
    } catch { return ""; }
  };
  const copySharedTaskURL = async (id: string) => copyShared(await resolveShareId(id));
  const copySharedTaskFormattedURL = async (id: string, title: string, number: string) =>
    copySharedFormatted(await resolveShareId(id), title, number);

  const labelsOnLoad = useFlag(HTPR_9890_TASK_DETAIL_LAYOUT_STABILITY_FLAG);
  const { data: labelsFromTQ, isRefetching } = useGetAllTaskLabels(
    _parsedTask.id,
    labelsOnLoad ? _parsedTask?.taskLabels : []
  );

  const taskTimer = useTaskTime(_parsedTask.id);
  return { _slugs, _currentTask, _currentUser, embedded, _parsedTask, currentUser, suspenseCommitMarkedRef, queryClient, undoData, undoAction, currentProject, setCurrentProject, nonEssentialReady, setNonEssentialReady, currentId, setCurrentTask, currentTask, editMode, setEditMode, requestDescriptionFocus, setEditState, focusOn, editModeCheck, onGoback, setIsSummaryExpand, isSummaryExpanded, refocusAndOpenTaskWriter, scrollSetting, showSubtaskLinkingModal, toggleSubtaskLinkingModal, showCommentDeleteModal, setShowCommentDeleteModal, showTaskDeleteModal, setShowTaskDeleteModal, setShowTaskOptionsModal, showRemoveSubtaskModal, setShowRemoveSubtaskModal, handlePinComment, handleStarTask, createContextOptionsForHTC, setShowRemindMeModal, editCommentHandler, replyToCommentHandler, toggleEmojiPicker, isRecording, scrollVirtualize, comments, setComments, carousalItems, setCarousalItems, defaultCommentFocus, showRemindMeModal, toggleHistory, newCommentIds, newCommentsSnapshotReady, virtualizer, visibleCommentIndices, virtualizeIndexes, scrollElementRef, markAsDone, navigateToNextTask, navigateToPreviousTask, callBackHandlerRemoveParent, dynamicTopValue, dynamicElementRef, setStickyElementHeight, followers, followerKeyPrefix, PostFollower, onWindowFocus, navigate, searchParams, lastGPress, hasScrolledToUnreadRef, readinessTaskRef, hasBottomScrolledRef, bottomScrollCancelRef, initialScrollGuard, initialScrollGenerationRef, lastM_APress, movingItem, setMovingItem, currentItemInTasksPlaylist, updateTaskInCache, moveItem, removeFromListWithStatus, getProjectIdxAndAllData, copyTaskURL, copyTaskFormattedURL, copySharedTaskFormattedURL, copySharedTaskURL, copyTitleAndTicketNumber, copyTicketNumber, removeRelation, router, sectionsForProjectTQ, priorityForTaskTQ, estimateForTaskTQ, sharedLink, labelsFromTQ, isRefetching, taskTimer };
}

export type useTaskDetailStateValue = ReturnType<typeof useTaskDetailState>;
