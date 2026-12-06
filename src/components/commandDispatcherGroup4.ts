import { CommandMode } from "@/models/enums";
import { notifyError } from "@/lib/errors/userError";
import globalConstants from "@/lib/constants";
import { AI_SUGGEST_REPLY_EVENT } from "@/lib/constants/aiEvents";
import { TOUR_IDS } from "@/lib/tours/types";
import type { createCommandDispatcher } from "./commandDispatcher";

type Context = Parameters<typeof createCommandDispatcher>[0];

export function dispatchCommandGroup4(context: Context, mode?: CommandMode, action?: string) {
  const {
  boardCloseHandler, setShowCommands, setCommandMode, undoLatest,
  _currentProject, setBoardZoomedOutByProject, currentUser, openSettings, setShowShortcuts,
  switchToTheme, followTaskHandler, unFollowTaskHandler, hasBulkSelection, bulkSelection,
  archiveHandler, acceptTaskHandler, removeNotificationHandler, setShowQuickTips, openAnnouncements,
  setShowTaskHistory, setToggleAllCommentsSignal, saveEmptySectionsAPI, hideActiveColumn, toggleShowArchivedOnBoard,
  callbackHandler, paletteContextOptions, setArchiveBoardScope, toggleBoardLayout, onMyTasks,
  myTasksViewsEnabled, setMyTasksColumnsPickerRequest, changeBoardLayout, pathname,
  goToProjectShortcut, router, setRailExpanded, setAppShellRail, redirectToManageSubscriptions,
  markUnread, GoToHandler, inViewObject, toggleBoardTimeTrackingHandler, redirectToTrash,
  saveTaskTemplateHandler, generateStatusUpdateHandler, toggleCreateTaskGlobally, duplicateTaskHandler, openAiWriterHandler,
  summarizeTicketHandler, viewSubTasksHandler, commentFunctionHandler, GoToOnboarding, isMbl,
  setShowAiChatInterface, showAiChatInterface, setAiChatAutoOpenSuppressed, setAiChatExplicitOpenAt, setAiChatPinned,
  aiChatPinned, setIsSidebarMode, copyCurrentPageURL, subscribeGoogleCalendar, copyURLFunctionHandler,
  moveTaskToInboxHandler, copyBranchNameHandler, starTaskHandler, setReminderHandler, myTasksSnoozeEnabled,
  removeParentHandler, removeSubtaskHandler, commentAudioSpeechToText, assignToMeHandler, toggleTimeTrackingHandler,
  toggleStalenessHandler, toggleStalenessViewHandler, toggleAutoArchiveHandler, sortByStalenessHandler, setCalendarSettings,
  endTour, setSelectedTourId, startTour, deleteAllChats,
  } = context;
  switch (mode) {
      case CommandMode.MyTasksSnooze:
        if (myTasksSnoozeEnabled) {
          setCommandMode(CommandMode.RemindMe);
          setShowCommands((prev) => ({ ...prev, mode: CommandMode.RemindMe }));
        } else {
          boardCloseHandler();
        }
        return;
      case CommandMode.RemoveParent:
        removeParentHandler();
        return;
      case CommandMode.RemoveSubtask:
        removeSubtaskHandler();
        return;
      case CommandMode.SuggestReply:
        if (!inViewObject.taskId) {
          notifyError(new Error("Open a task first to suggest a reply"), { action: "suggest-reply", fallback: "Open a task first to suggest a reply", bucket: "user" });
          boardCloseHandler();
          break;
        }
        boardCloseHandler();
        window.dispatchEvent(new CustomEvent(AI_SUGGEST_REPLY_EVENT));
        break;
      case CommandMode.SpeechToText:
        commentAudioSpeechToText();
        return;
      case CommandMode.AssignToMe:
        if (hasBulkSelection && bulkSelection) {
          void bulkSelection
            .assignSelected(currentUser, "assign")
            .finally(boardCloseHandler);
          return;
        }
        assignToMeHandler();
        return;
      case CommandMode.ToggleTimeTracking:
        void toggleTimeTrackingHandler();
        return;
      case CommandMode.ToggleStaleness:
        void toggleStalenessHandler();
        return;
      case CommandMode.ToggleStalenessView:
        void toggleStalenessViewHandler();
        return;
      case CommandMode.ToggleAutoArchive:
        void toggleAutoArchiveHandler();
        return;
      case CommandMode.SortByTimeInColumn:
        void sortByStalenessHandler("TimeInColumn");
        return;
      case CommandMode.SortByLastComment:
        void sortByStalenessHandler("TimeWithoutComment");
        return;
      case CommandMode.CalendarSettings:
        openSettings("calendar");
        boardCloseHandler();
        return;
      case CommandMode.ToggleCalendarWeekends:
        setCalendarSettings((current) => ({
          ...current,
          showWeekends: !current.showWeekends,
        }));
        boardCloseHandler();
        return;
      case CommandMode.CalendarWeekStartsMonday:
        setCalendarSettings((current) => ({
          ...current,
          weekStartsOn: "monday",
        }));
        boardCloseHandler();
        return;
      case CommandMode.CalendarWeekStartsSunday:
        setCalendarSettings((current) => ({
          ...current,
          weekStartsOn: "sunday",
        }));
        boardCloseHandler();
        return;
      case CommandMode.ToggleSystemTheme:
        switchToTheme("system");
        boardCloseHandler();
        break;
      case CommandMode.StartKanbanTutorial:
        if (pathname?.startsWith("/project") || pathname?.match(/^\/[^\/]+$/)) {
          endTour();
          setSelectedTourId(TOUR_IDS.PROJECT);
          setTimeout(() => {
            startTour(TOUR_IDS.PROJECT);
          }, 150);
          boardCloseHandler();
        } else {
          notifyError(new Error("Please navigate to a kanban board to start the tutorial"), { action: "start-kanban-tutorial", fallback: "Please navigate to a kanban board to start the tutorial", bucket: "user" });
          boardCloseHandler();
        }
        break;
      case CommandMode.StartTaskWriterTutorial:
        if (pathname?.startsWith("/project") || pathname?.match(/^\/[^\/]+$/)) {
          endTour();
          setSelectedTourId(TOUR_IDS.TASK_WRITER);
          setTimeout(() => {
            startTour(TOUR_IDS.TASK_WRITER);
          }, 150);
          boardCloseHandler();
        } else {
          notifyError(new Error("Please navigate to a kanban board to start the tutorial"), { action: "start-task-writer-tutorial", fallback: "Please navigate to a kanban board to start the tutorial", bucket: "user" });
          boardCloseHandler();
        }
        break;
      case CommandMode.CopyCommentContent:
        commentFunctionHandler("CopyCommentContent");
        return;
      case CommandMode.GotoProjectInbox:
        GoToHandler(
          `${globalConstants.inboxRoute}&projectId=${_currentProject?.id}`
        );
        return;
      case CommandMode.DeleteAllChats:
        deleteAllChats();
        return;

      case CommandMode.CreateCustomField:
        break;

      case CommandMode.TaskDescriptionVersions:
        break;

      default:
        break;
  }
}
