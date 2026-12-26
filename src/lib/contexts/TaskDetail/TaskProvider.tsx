"use client";
import type { CommentId, ProjectId, TaskId } from "@/lib/ids";
import React, {
  createContext,
  useContext,
  ReactNode,
  useState,
  useMemo,
  useCallback,
  startTransition,
  type RefObject,
} from "react";
import {
  IAllCommands,
  IAttachment,
  IComment,
  IDraft,
  ITask,
  IUploadingDescription,
  IUser,
  StackedType,
  TCarousalItems,
} from "@/models/model";
import useTaskDetailGlobalStates, {
  IShow,
  TReturnFocusedEl,
} from "@/hooks/Task Detail/useTaskDetailGlobalStates";
import { ScrollSetting, ViewVisibility } from "@prisma/client";
import { Virtualizer } from "@tanstack/react-virtual";
import type { SerializedAgentRunActivity } from "@/lib/agentRuns/model";
import type { TaskThreadFeedItem } from "@/lib/agentRuns/taskActivityFeed";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/General/useAuth";
import { useHydrated } from "@/hooks/General/useHydrated";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10738_STEADY_TICKET_ROWS_FLAG } from "@/lib/flags/definitions/htpr-10738-steady-ticket-rows";
import { getUnreadSnapshot, openNewComments } from "@/hooks/Task Detail/CommentAndDescriptionHooks/commentAndDescriptionHelpers";
import { adoptTaskDetailServerSeed, type TaskDetailServerSeed } from "@/lib/taskDetailReads";

interface TaskContextProps {
  children?: ReactNode;
  parsedTask: string;
  serverTaskSeed?: TaskDetailServerSeed;
  descriptionStart?: "server" | "live";
  viewer?: Pick<IUser, "id" | "displayName" | "photoURL">;
  allowPerks: boolean;
  _comments: string;
  _initialStacked: StackedType;
  stack: any;
  scrollSetting: ScrollSetting;
  isShareView?: boolean;
  embedded?: boolean;
  cachedNavigation?: boolean;
  cachedEditorAfterPaint?: boolean;
  scrollElementRef?: RefObject<HTMLDivElement | null>;
}

export type ITaskDetailEditMode =
  | "title"
  | "description"
  | "assignees"
  | "comment"
  | "new-comment-ai"
  | null
  | "edit-comment"
  | "edit-comment-ai"
  | "description-ai";
interface GlobalStates extends TaskContextProps {
  secondaryPanelsReady: boolean;
  cachedLayout: boolean;
  parsedTask: string;
  allowPerks: boolean;
  _comments: string;

  editMode: ITaskDetailEditMode;
  setEditMode: React.Dispatch<React.SetStateAction<ITaskDetailEditMode>>;
  currentTask: ITask | null;
  setCurrentTask: React.Dispatch<React.SetStateAction<ITask | null>>;
  currentId: string;
  setCurrentId: React.Dispatch<React.SetStateAction<string>>;
  focusOn: (
    id: string,
    scroll?: boolean,
    behavior?: ScrollBehavior,
    block?: ScrollLogicalPosition | any,
    avoidDocumentFocus?: boolean
  ) => void;
  currentItemInTasksPlaylist: {
    projectId: ProjectId | number;
    uniqueIndex: any;
  };
  onGoback: () => void;
  editModeCheck: boolean;
  editState: number | null;
  setEditState: React.Dispatch<React.SetStateAction<number | null>>;
  forceOpenEdit: (
    mode: "title" | "description" | "assignees" | "comment" | null
  ) => void;
  loading: boolean;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setIsSummaryExpand: React.Dispatch<React.SetStateAction<boolean>>;
  isSummaryExpanded: boolean;
  refocusAndOpenTaskWriter: (prevActive: string) => void;
  EnterCommentCreateMode: (shouldTriggerAi?: boolean) => void;
  editDescriptionHandler: (shouldTriggerAi?: boolean) => void;
  editCommentHandler: (currentIndex: number, shouldTriggerAi?: boolean) => void;
  description: string;
  setDescription: React.Dispatch<React.SetStateAction<string>>;
  descriptionFocusRequest: { taskId: TaskId | number; nonce: number } | null;
  requestDescriptionFocus: (taskId: TaskId | number) => void;
  stacked: StackedType;
  setStacked: React.Dispatch<React.SetStateAction<StackedType>>;
  agentLaneFold: { taskId: TaskId | number | undefined; collapsed: boolean; version: number };
  setAgentLaneFold: React.Dispatch<React.SetStateAction<{ taskId: TaskId | number | undefined; collapsed: boolean; version: number }>>;
  returnCurrentFocusedType(): TReturnFocusedEl;
  CTRL_J_ENTER_Handler: (shouldTriggerAi?: boolean) => void;
  comments: IComment[];
  setComments: React.Dispatch<React.SetStateAction<IComment[]>>;
  agentRunActivities: SerializedAgentRunActivity[];
  setAgentRunActivities: React.Dispatch<
    React.SetStateAction<SerializedAgentRunActivity[]>
  >;
  newCommentIds: (CommentId | number)[];
  setNewCommentIds: React.Dispatch<React.SetStateAction<(CommentId | number)[]>>;
  newCommentsLastReadAt: string | Date | null;
  setNewCommentsLastReadAt: React.Dispatch<React.SetStateAction<string | Date | null>>;
  newCommentsSnapshotReady: boolean;
  setNewCommentsSnapshotReady: React.Dispatch<React.SetStateAction<boolean>>;
  liveRowsPendingFor: (descriptionFirst: boolean) => boolean;
  showLiveRows: () => void;
  toggleSubtaskLinkingModal: () => void;
  showSubtaskLinkingModal: boolean;
  showCommentDeleteModal: boolean;
  setShowCommentDeleteModal: React.Dispatch<React.SetStateAction<boolean>>;
  hasDraft: boolean;
  hasDraftInit: boolean;
  setHasDraftInit: React.Dispatch<React.SetStateAction<boolean>>;
  hasCommentDraft: boolean;
  showTaskDeleteModal: boolean;
  setShowTaskDeleteModal: React.Dispatch<React.SetStateAction<boolean>>;
  showRemindMeModal: boolean;
  setShowRemindMeModal: React.Dispatch<React.SetStateAction<boolean>>;
  showTaskOptionsModal: boolean;
  setShowTaskOptionsModal: React.Dispatch<React.SetStateAction<boolean>>;
  showRemoveSubtaskModal: boolean;
  setShowRemoveSubtaskModal: React.Dispatch<React.SetStateAction<boolean>>;
  handlePinComment: (commentId: `${CommentId}` | string, type: ViewVisibility) => Promise<void>;
  handleStarTask: () => Promise<void>;
  createContextOptionsForHTC: () => IAllCommands;
  replyToCommentHandler: (currentIndex: number) => string | undefined;
  InsertContentInCommentInput: (content: string, quoter: IUser) => void;
  replyQuote: string | null;
  setReplyQuote: React.Dispatch<React.SetStateAction<string | null>>;
  toggleEmojiPicker: (commentIndex: number) => void;
  showEmojiPickerAtComment: IShow | undefined;
  setShowEmojiPickerAtCount: React.Dispatch<
    React.SetStateAction<IShow | undefined>
  >;
  isRecording: boolean;
  toggleRecording: (val: boolean) => void;
  uploadingComments: any[];
  setUploadingComments: (payload: any) => unknown;
  uploadingDescription: IUploadingDescription | undefined;
  setUploadingDescription: React.Dispatch<
    React.SetStateAction<IUploadingDescription | undefined>
  >;
  virtualizer: Virtualizer<any, Element>;
  _count: number;
  scrollVirtualize: (
    type: "new-comment" | "comment" | "description" | "edit-description",
    commentIndex?: number,
    end?: boolean,
    withCommentId?: boolean
  ) => void;
  listRef: React.MutableRefObject<HTMLDivElement | null>;
  stackData: boolean;
  foldCommentsFromFirstPaint: boolean;
  showHistory: boolean;
  toggleHistory: () => void;
  visibleCommentIndices: number[];
  visibleFeedItems: TaskThreadFeedItem[];
  virtualizeIndexes: {
    totalCount: number;
    taskInfoVirtualIndex: number;
    descriptionVirtualIndex: number;
    descriptionBottomVirtualIndex: number;
    commentsStartVirtualIndex: number;
    uploadingCommentsStartVirtualIndex: number;
    numberOfComments: number;
    numberOfUploadingComments: number;
  };
  carousalItems: TCarousalItems;
  setCarousalItems: React.Dispatch<React.SetStateAction<TCarousalItems>>;
  showScrollToTop: boolean;
  setShowScrollToTop: React.Dispatch<React.SetStateAction<boolean>>;
  defaultCommentFocus: () => void;
  draftsFromTQ: IDraft[];
  draftsHydrated: boolean;
}

const TaskContext = createContext<GlobalStates | undefined>(undefined);

const TasksProvider: React.FC<TaskContextProps> = ({ children, ...props }) => {
  const [loading, setLoading] = useState<boolean>(false);
  const drawsThreadOnServer = useFlag(HTPR_10738_STEADY_TICKET_ROWS_FLAG) && props.descriptionStart === "server";
  const initialTask = useMemo(() => JSON.parse(props.parsedTask), [props.parsedTask]);
  const [firstThread] = useState(() => {
    if (!drawsThreadOnServer || !props.viewer) return { newCommentIds: [], lastReadAt: null, stacked: props._initialStacked };
    const { comments = [], lastReadAt = null } = JSON.parse(props._comments);
    const { ids } = getUnreadSnapshot(comments, initialTask.id, props.viewer.id, lastReadAt, null, []);
    return { newCommentIds: ids, lastReadAt, stacked: openNewComments(comments, ids, props._initialStacked) };
  });
  const [newCommentIds, setNewCommentIds] = useState<number[]>(firstThread.newCommentIds);
  const [newCommentsLastReadAt, setNewCommentsLastReadAt] = useState<string | Date | null>(firstThread.lastReadAt);
  const [newCommentsSnapshotReady, setNewCommentsSnapshotReady] =
    useState<boolean>(false);
  const hydrated = useHydrated();
  const [liveRowsPending, setLiveRowsPending] = useState(() => props.descriptionStart === "server" && (!hydrated || !!props.cachedEditorAfterPaint));
  const showLiveRows = useCallback(() => startTransition(() => setLiveRowsPending(false)), []);
  const liveRowsPendingFor = useCallback((descriptionFirst: boolean) => descriptionFirst && liveRowsPending, [liveRowsPending]);
  const queryClient = useQueryClient();
  const { authenticatedUserId } = useAuth();
  useMemo(() => {
    if (!props.embedded && !props.isShareView) adoptTaskDetailServerSeed(queryClient, authenticatedUserId, initialTask, props.serverTaskSeed);
  }, [props.embedded, props.isShareView, props.serverTaskSeed, authenticatedUserId, initialTask, queryClient]);
  const taskGlobalStates = useTaskDetailGlobalStates(
    initialTask,
    props._comments,
    firstThread.stacked,
    props.stack,
    props.isShareView ?? false,
    props.scrollElementRef,
    props.cachedNavigation ?? false,
  );
  const forceOpenEdit = (
    mode: "title" | "description" | "assignees" | "comment" | null
  ) => {
    taskGlobalStates.setEditMode(mode);
  };

  const modalState: GlobalStates = {
    ...props,
    ...taskGlobalStates,
    loading,
    setLoading,
    newCommentIds,
    setNewCommentIds,
    newCommentsLastReadAt,
    setNewCommentsLastReadAt,
    newCommentsSnapshotReady,
    setNewCommentsSnapshotReady,
    liveRowsPendingFor,
    showLiveRows,
    forceOpenEdit,
  };

  return (
    <TaskContext.Provider value={modalState}>{children}</TaskContext.Provider>
  );
};

const useTaskDetailGlobalStateContext = () => {
  const context = useContext(TaskContext);
  if (!context) {
    throw new Error("usetaskscontext must be used within a CommentsProvider");
  }
  return context;
};

export { TaskContext, TasksProvider, useTaskDetailGlobalStateContext as useTaskContext };
