import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import type { QueryClient } from "@tanstack/react-query";
import type { INotification, ISavedContent, IUser, QueryParams, TRemoveFromInboxMode } from "@/models/model";
import type { IGlobalNotificationFocus } from "@/store";
import type { SetterOrUpdater } from "@/lib/state";
import type { InboxQueryPayload } from "@/utils/helperFunctions/helperFunctions";
import type { IUserDraft } from "@/hooks/General/useGetUserDrafts";
import { getInboxDocument, type InboxDocument } from "@/lib/firstScreen/inboxDocument";
import { inboxDataQueryKey } from "@/hooks/Inbox/useGetNotifications";
import { updateInboxOptimistically } from "@/lib/inboxSync/optimistic";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { resolveInboxOpeningPosition } from "@/lib/inboxKeyboardNavigation";
import { reconcileInboxRows, resolveCreateTaskSeed, resolveSubTaskSeed, scrollInboxToInitialRow } from "@/app/inbox/inboxHelpers";

type Focus = IGlobalNotificationFocus;
type Rows = INotification[][] | undefined;
type Undo = (data: any, toastId: string) => Promise<void>;

type InboxPageDeps = {
  router: { replace: (url: string) => void }; queryParams: QueryParams; notifications: InboxQueryPayload | undefined;
  trigger: "ShowAll" | undefined; setTrigger: (trigger: "ShowAll" | undefined) => void;
  setGlobalFocus: SetterOrUpdater<Focus>; setInitialIndexReset: (index: number) => void; inboxSearch: string;
  visibleNotifications: Rows; rows: INotification[] | undefined; inboxDocument: InboxDocument | null;
  setRows: (rows: Rows) => void; setFirstRows: (rows: INotification[] | undefined) => void;
  setSelected: (notification: INotification | null | undefined) => void; drafts: IUserDraft[];
  archiveSafeEnabled: boolean; globalFocus: Focus; currentUser: IUser; queryClient: QueryClient;
  starTask: (taskId: number, projectId: number) => Promise<{ status: number; data: ISavedContent }>;
  archiveNotificationGetter: (notification: INotification, mode: TRemoveFromInboxMode, undoHandler: any) => Promise<boolean>;
  undoHandler: Undo; undoAction: (mode: "UNDO_INBOX_ARCHIVE", data: any) => Promise<any> | void;
  toggleCreateTaskGlobally: (seed?: ReturnType<typeof resolveCreateTaskSeed>) => void;
};

export const useInboxDocumentAndOpening = ({
  snapshot, currentUser, queryClient, preselectedProject, preselectedSplit, globalFocus,
}: {
  snapshot: Parameters<typeof getInboxDocument>[0]; currentUser: IUser; queryClient: QueryClient;
  preselectedProject?: string; preselectedSplit?: string; globalFocus: Focus;
}) => {
  const [inboxDocument] = useState(() => {
    const candidate = getInboxDocument(snapshot, currentUser.id);
    const cached = queryClient.getQueryData<InboxQueryPayload>(inboxDataQueryKey(currentUser.id));
    return cached?.serverDocumentGeneration === candidate?.scope.generation ? candidate : null;
  });
  const [seeded] = useState(() => Boolean(inboxDocument));
  const inboxTab = `${preselectedProject ?? ""}|${preselectedSplit ?? ""}`;
  const [openingTab] = useState(inboxTab);
  const [inboxOpening] = useState(() => resolveInboxOpeningPosition({
    split: preselectedSplit, projectId: preselectedProject, lastIndex: globalFocus.currIdx,
  }));
  const [initialIndexReset, setInitialIndexReset] = useState<number>(inboxOpening.index);
  return { inboxDocument, seeded, inboxTab, openingTab, inboxOpening, initialIndexReset, setInitialIndexReset };
};

export const useInboxPageRuntime = ({
  router, queryParams, notifications, trigger, setTrigger, setGlobalFocus, setInitialIndexReset, inboxSearch,
  visibleNotifications, rows, inboxDocument, setRows, setFirstRows, setSelected, drafts, archiveSafeEnabled,
  globalFocus, currentUser, queryClient, starTask, archiveNotificationGetter, undoHandler, undoAction,
  toggleCreateTaskGlobally,
}: InboxPageDeps) => {
  const navigateTabs = (newValue: number) => {
    document.getElementById(`tab-${newValue}`)?.scrollIntoView({ behavior: inboxConfig.scroll.desktopBehavior, inline: "center", block: "center" });
    setGlobalFocus({ currSplit: newValue, currIdx: 0 });
    const tab = notifications?.structuredData?.tabs?.[newValue];
    const projectIdParam = tab?.projectId != null ? `&projectId=${tab.projectId}` : "";
    const tutorialParams = queryParams?.tutorial === "1" ? "&tutorial=1" : "";
    router.replace(`/inbox?split=${encodeURIComponent(tab.project)}${projectIdParam}${tutorialParams}`);
    if (trigger !== undefined) setTrigger(undefined);
    setInitialIndexReset(0);
  };

  const toggleCreateTask = useCallback(() => {
    const seed = resolveCreateTaskSeed(visibleNotifications, globalFocus.currSplit, globalFocus.currIdx);
    if (seed) toggleCreateTaskGlobally(seed);
    else toggleCreateTaskGlobally();
  }, [rows, globalFocus, visibleNotifications]);

  const createSubTask = useCallback(() => {
    const seed = resolveSubTaskSeed(rows, globalFocus.currIdx);
    if (seed) toggleCreateTaskGlobally(seed);
  }, [rows, globalFocus]);

  const htcCallbackHandler = (_payload: any, mode: string) => {
    if (mode === "CreateSubTask") createSubTask();
  };
  const prevInboxSearchRef = useRef(inboxSearch);
  useEffect(() => {
    if (prevInboxSearchRef.current !== inboxSearch) {
      prevInboxSearchRef.current = inboxSearch;
      setGlobalFocus((prev) => ({ ...prev, currIdx: 0 }));
      return;
    }
    if (!visibleNotifications || !inboxSearch.trim()) return;
    setGlobalFocus((prev) => {
      const maxIdx = Math.max(0, (visibleNotifications[prev.currSplit]?.length ?? 1) - 1);
      return prev.currIdx > maxIdx ? { ...prev, currIdx: maxIdx } : prev;
    });
  }, [inboxSearch, visibleNotifications, setGlobalFocus]);

  const initialScroll = async () => scrollInboxToInitialRow(visibleNotifications, globalFocus.currSplit, initialIndexReset, setGlobalFocus);

  const lastFocusedNotificationId = useRef<string | null>(null);
  const newCommentsHandler = () =>
    reconcileInboxRows(
      notifications?.structuredData?.data, globalFocus?.currSplit, globalFocus.currIdx, trigger,
      setGlobalFocus, setRows, setFirstRows, setSelected, lastFocusedNotificationId,
    );

  const initialDocumentRows = useRef(inboxDocument?.data.payload.structuredData.data);
  useEffect(() => {
    if (initialDocumentRows.current === notifications?.structuredData?.data && inboxDocument) return;
    initialDocumentRows.current = undefined;
    newCommentsHandler();
  }, [notifications?.structuredData?.data, trigger]);

  const starTaskUpdateInCache = async (notification: INotification) => {
    const response = await starTask(notification.taskId, notification.projectId);
    const content = response.status === 200 ? [{ ...response.data }] : [];
    toast(`${response.status === 200 ? "Starred" : "Unstarred"} Task ${notification.task?.ticketNumber?.toUpperCase()}`);
    const cachePayload = updateInboxOptimistically({
      queryClient, queryKey: inboxDataQueryKey(currentUser.id), accountId: currentUser.id,
      mutation: { type: "set_saved_content", notificationId: notification.id, savedContent: content },
    });
    if (!cachePayload) return;
    setRows(cachePayload.structuredData.data);
    await queryClient.invalidateQueries({ queryKey: inboxDataQueryKey(currentUser.id), exact: true });
  };

  const markAsDone = async (notification: INotification, _index: number, mode: TRemoveFromInboxMode) =>
    archiveNotificationGetter(notification, mode, undoHandler);

  const bulkUndoHandler = async (data: any, toastId: string) => {
    await undoAction("UNDO_INBOX_ARCHIVE", data);
    queryClient.refetchQueries({ queryKey: inboxConfig.undo.queryKey });
    toast.dismiss(toastId);
  };

  const splitLengths = (notifications?.structuredData?.data ?? inboxDocument?.data.payload.structuredData.data ?? []).map((row) => row.length);
  const unsavedCommentDrafts = drafts.filter((draft) => draft.type === "Comment" && draft.saved !== true).length;
  const activeSplit = notifications?.structuredData?.tabs[globalFocus.currSplit]?.project;
  const canArchiveSafe = archiveSafeEnabled && (activeSplit === "Updates" || activeSplit === "Important" || activeSplit === "Agents");

  return {
    navigateTabs, toggleCreateTask, htcCallbackHandler, initialScroll, newCommentsHandler, starTaskUpdateInCache,
    markAsDone, bulkUndoHandler, splitLengths, unsavedCommentDrafts, activeSplit, canArchiveSafe,
  };
};
