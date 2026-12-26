import { CommandMode } from "@/models/enums";

export type CommandGroup = 1 | 2 | 3 | 4;

const GROUP_1_COMMANDS: ReadonlySet<CommandMode> = new Set([
  CommandMode.UndoLatest, CommandMode.ReloadApp, CommandMode.ToggleBoardZoom,
  CommandMode.EditBoard, CommandMode.AutoAssignColumn, CommandMode.ArchiveBoard,
  CommandMode.Setting, CommandMode.SetTheme, CommandMode.ToggleDarkMode,
  CommandMode.BoardSettings, CommandMode.ManageTeams, CommandMode.ManageBoards,
  CommandMode.AICustomInstruction, CommandMode.Skills, CommandMode.NewBoard,
  CommandMode.BoardCreationAssistant, CommandMode.ToggleWhiteTheme, CommandMode.ToggleFilterValueMatch,
  CommandMode.ToggleAmoledTheme, CommandMode.ToggleRoundedTheme, CommandMode.ToggleDiaTheme,
  CommandMode.ToggleGraphite2Theme, CommandMode.ToggleDarkTheme, CommandMode.InviteMember,
  CommandMode.FollowTask, CommandMode.UnFollowTask, CommandMode.ArchiveTask,
  CommandMode.AcceptTask, CommandMode.DeclineTask, CommandMode.RemoveTaskNotification,
  CommandMode.QuickTips, CommandMode.ShowAnnouncements, CommandMode.ToggleHistory,
  CommandMode.ToggleAllComments, CommandMode.ToggleEmptyColumns, CommandMode.HideColumn,
  CommandMode.ToggleArchivedOnBoard, CommandMode.ToggleArchivedSearchResults, CommandMode.ArchiveShowActiveBoardsOnly,
  CommandMode.ArchiveShowAllBoards, CommandMode.ArchiveShowArchivedBoardsOnly, CommandMode.ToggleBoardLayout,
  CommandMode.ConfigureTableColumns, CommandMode.ManageCustomFields, CommandMode.GoToBoardSurface,
  CommandMode.GoToTableSurface, CommandMode.ToggleRailExpanded,
]);

const GROUP_2_COMMANDS: ReadonlySet<CommandMode> = new Set([
  CommandMode.ToggleAppShellRail, CommandMode.ManageTeamMembers, CommandMode.TeamSettings,
  CommandMode.Shortcut, CommandMode.MarkUnread, CommandMode.SwipeThroughUnread,
  CommandMode.ClearInboxToZero, CommandMode.ArchiveAllReadNotifications, CommandMode.ArchiveReactionNotifications,
  CommandMode.SearchTask, CommandMode.GotoInbox, CommandMode.GotoSnippets,
  CommandMode.GoToBoard, CommandMode.GotoInboxArchives, CommandMode.GotoReminders,
  CommandMode.GoToTimers, CommandMode.GoToTimeThisTask, CommandMode.LogTimeOnTask,
  CommandMode.GoToTimeThisBoard, CommandMode.GotoReports, CommandMode.BoardVelocity,
  CommandMode.GotoBoardVelocityReport, CommandMode.ToggleBoardTimeTracking, CommandMode.GoToTimeMyWeek,
  CommandMode.GoToWelcome, CommandMode.HelpCenter, CommandMode.GotoTrash,
  CommandMode.GotoTaskArchives, CommandMode.GoToAllTasks, CommandMode.GoToMyTasks,
  CommandMode.SaveTaskTemplate, CommandMode.GenerateStatusUpdate, CommandMode.CreateTask,
  CommandMode.CreateTaskWithAiWriter, CommandMode.UseSnippet, CommandMode.CreateSnippet,
  CommandMode.CreateSnippetFromDraft, CommandMode.DuplicateTask,
]);

const GROUP_3_COMMANDS: ReadonlySet<CommandMode> = new Set([
  CommandMode.DuplicateTaskToBoard, CommandMode.OpenAiTaskWriter, CommandMode.SummarizeTicket,
  CommandMode.ViewSubTasks, CommandMode.CopyCommentURL, CommandMode.BranchInNewChat,
  CommandMode.CopyCommentToAiChat, CommandMode.SummarizeComment, CommandMode.FastLikeComment,
  CommandMode.GoToOnboarding, CommandMode.AIChatInterface, CommandMode.PinAIChatOpen,
  CommandMode.FullScreenAIChat, CommandMode.ToggleAIChatView, CommandMode.CreateTaskFromComment,
  CommandMode.CopyViewURL, CommandMode.SubscribeGoogleCalendar, CommandMode.CopyUrlTask,
  CommandMode.ShowInInbox, CommandMode.CopyFormattedURLTask, CommandMode.CopyPublicUrlTask,
  CommandMode.CopyPublicFormattedUrlTask, CommandMode.CopyTaskID, CommandMode.CopyTaskTitleAndID,
  CommandMode.CopyBranchName, CommandMode.StarTask, CommandMode.StarComment,
  CommandMode.PinComment, CommandMode.BlockerComment, CommandMode.ReplyToComment,
  CommandMode.ReactToComment, CommandMode.EditComment, CommandMode.GoToDrafts,
  CommandMode.GoToStarred, CommandMode.GoToPinned, CommandMode.GoToAgents,
  CommandMode.ManageAgents, CommandMode.GoToAgentChat, CommandMode.AgentChatNextAgent,
  CommandMode.AgentChatPreviousAgent, CommandMode.AgentChatSendMessage, CommandMode.AgentChatOpenLinks,
  CommandMode.AgentChatAddAgent, CommandMode.AgentChatNextTeam, CommandMode.AgentChatPreviousTeam,
  CommandMode.DisabledAgents, CommandMode.GoToCalender, CommandMode.GoToDueDates,
  CommandMode.SetReminder,
]);

export function getCommandGroup(mode?: CommandMode): CommandGroup {
  if (mode === undefined) return 4;
  if (GROUP_1_COMMANDS.has(mode)) return 1;
  if (GROUP_2_COMMANDS.has(mode)) return 2;
  if (GROUP_3_COMMANDS.has(mode)) return 3;
  return 4;
}
