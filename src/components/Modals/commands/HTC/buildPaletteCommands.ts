import { CommandMode } from "@/models/enums";
import type { IAllCommands, IProject } from "@/models/model";
import type { BoardLayout } from "@/store";
import { pageCommandGroups } from "@/lib/pages/commands";
import { LEFT_SIDEBAR_KEY } from "@/lib/leftSidebar";
import { pinCommentGroupFirst } from "@/lib/htc/pinCommentGroupFirst";
import { getActiveEmptySectionSettingFromProject, getActiveStalenessFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import type { CommandGroup, ICommandList } from "./HTCTypes";
import { getMobileCommandGroups } from "./AllCommands";
import { getHTCFrecencyScore } from "./htcFrecency";
import { boardCommands as getBoardCommands } from "./domains/boardCommands";

const DESTRUCTIVE_COMMAND_MODES = [CommandMode.DeleteBoard, CommandMode.DeleteColumn];

type PaletteCommandOptions = {
  now: number; boardLayout: BoardLayout; calendarSettings: { showWeekends: boolean };
  projects: IProject[]; currentProject: IProject | null; frequentlyUsed: Record<string, ICommandList>;
  contextOptions?: IAllCommands; getCommands: (options?: IAllCommands) => CommandGroup[];
  columnArchiveEnabled: boolean; triageInboxEnabled: boolean; appShellRailOn?: boolean;
  kanbanSelectAllEnabled: boolean; selectedTasksFirst: boolean; pinCommentActions: boolean;
  pageActions: { version: number } | null; pagesEnabled: boolean; standalonePages: boolean;
  pathname: string | null; isMobile: boolean; onAgentChat: boolean; onCalendar: boolean; onMyTasks: boolean;
  showByokApiKeys?: boolean; hiddenBasetenCommandKey?: string; hiddenAlwaysUseCommandKey?: string;
  hiddenXaiCommandKeys: string; hiddenGithubCommandKey: string | null;
  autoTaskDescriptionsEnabled: boolean; isTicketPrefixCommandVisible: (command: ICommandList) => boolean;
  hideLeftSidebar: boolean; leftSidebarName: string;
};

export function buildPaletteCommands({
  now, boardLayout, calendarSettings, projects, currentProject, frequentlyUsed, contextOptions,
  getCommands, columnArchiveEnabled, triageInboxEnabled, appShellRailOn, kanbanSelectAllEnabled,
  selectedTasksFirst, pinCommentActions, pageActions, pagesEnabled, standalonePages, pathname,
  isMobile, onAgentChat, onCalendar, onMyTasks, showByokApiKeys, hiddenBasetenCommandKey,
  hiddenAlwaysUseCommandKey, hiddenXaiCommandKeys, hiddenGithubCommandKey,
  autoTaskDescriptionsEnabled, isTicketPrefixCommandVisible, hideLeftSidebar, leftSidebarName,
}: PaletteCommandOptions): CommandGroup[] {
  const layoutCommandName = boardLayout === "table" ? "Switch to board layout" : "Switch to table layout";
  const emptyColumnsCommandName =
    getActiveEmptySectionSettingFromProject(currentProject) === "Hidden"
      ? "Show empty board columns" : "Hide empty board columns";
  const scoreCommand = (command: ICommandList) => {
    const usage = frequentlyUsed[command.key];
    return getHTCFrecencyScore(usage?.frequency, usage?.lastUsedAt, now);
  };
  const boardCommands = getBoardCommands({
    projects, currentProject, onMyTasks, myTasksViewsEnabled: true,
    myTasksScopesEnabled: true, columnArchiveEnabled, context: contextOptions?.context,
  });
  const registryGroups = getCommands({
    context: "Others", ...contextOptions, triageInboxEnabled, appShellRailOn, agentChatOn: onAgentChat,
    projectOptions: {
      stalenessEnabled: !!currentProject?.stalenessEnabled,
      stalenessViewEnabled: getActiveStalenessFromProject(currentProject),
      autoArchiveEnabled: currentProject?.autoArchiveAfterDays != null,
    },
    kanbanSelectAllEnabled: kanbanSelectAllEnabled && !!contextOptions?.kanbanSelectAllEnabled,
  }).map((group) => ({
    ...group,
    commandLists: group.commandLists.filter((command) =>
      (command.commandMode !== CommandMode.ManageTeamAIAPIKeys || showByokApiKeys) &&
      command.key !== hiddenBasetenCommandKey &&
      command.key !== hiddenAlwaysUseCommandKey &&
      !hiddenXaiCommandKeys.split(" ").includes(command.key) &&
      command.key !== hiddenGithubCommandKey &&
      (command.key !== "settingsTaskPageSuggestDescriptionsFromTaskTitles" || autoTaskDescriptionsEnabled) &&
      isTicketPrefixCommandVisible(command) &&
      (command.commandMode !== CommandMode.ToggleBoardTimeTracking || !!currentProject) &&
      (command.commandMode !== CommandMode.ConfigureTableColumns || boardLayout === "table" || onMyTasks) &&
      (![CommandMode.ToggleCalendarWeekends, CommandMode.CalendarWeekStartsMonday,
        CommandMode.CalendarWeekStartsSunday].includes(command.commandMode) || onCalendar)
    ).map((command) => {
      if (command.commandMode === CommandMode.ToggleBoardLayout) return { ...command, name: layoutCommandName };
      if (command.commandMode === CommandMode.ToggleEmptyColumns) return { ...command, name: emptyColumnsCommandName };
      if (command.commandMode === CommandMode.ToggleBoardTimeTracking) {
        return { ...command,
          name: currentProject?.timeTrackingEnabled
            ? "Turn off time tracking for this board" : "Turn on time tracking for this board",
        };
      }
      if (command.commandMode === CommandMode.ToggleCalendarWeekends) {
        return { ...command, name: calendarSettings.showWeekends ? "Hide weekends" : "Show weekends" };
      }
      return command;
    }),
  }));
  registryGroups.find((group) => group.group === "Board")?.commandLists.push({
    key: "toggleTableTitleWrap", name: "Toggle title wrap (table view)", commandMode: CommandMode.Command,
    keywords: "table title wrap truncate multiline single line",
  });
  if (hideLeftSidebar && appShellRailOn && !isMobile) registryGroups.find((group) => group.group === "App shell surfaces")?.commandLists.push({
    key: "toggleLeftSidebar", name: leftSidebarName, keyboard: ["CTRL", LEFT_SIDEBAR_KEY],
    commandMode: CommandMode.Command, keywords: "hide show left sidebar rail navigation full width focus" });
  const boardsInsertIndex = contextOptions?.commentOptions ? 2 : 1;
  const commandGroups = [
    ...registryGroups.slice(0, boardsInsertIndex),
    ...(boardCommands.length > 0 ? [{ group: "Boards", commandLists: boardCommands }] : []),
    ...(pagesEnabled && standalonePages ? pageCommandGroups(pathname) : []),
    ...registryGroups.slice(boardsInsertIndex),
  ].map((group) => ({
    ...group,
    commandLists:
      (pinCommentActions && group.group === "Comment") ||
      (selectedTasksFirst && group.commandLists.some((command) => command.key === "bulkMoveToColumn"))
        ? group.commandLists
        : [...group.commandLists].sort((left, right) => scoreCommand(right) - scoreCommand(left)),
  }));
  if (contextOptions?.context === "Task" && !selectedTasksFirst) {
    const taskGroups = getMobileCommandGroups(commandGroups, isMobile);
    return pinCommentActions ? pinCommentGroupFirst(taskGroups) : taskGroups;
  }
  const canonicalCommands = new Map(
    commandGroups.flatMap((group) => group.commandLists).map((command) => [command.key, command])
  );
  let suggestableFrequentlyUsed = Object.entries(frequentlyUsed).filter(([key]) => canonicalCommands.has(key));
  if (kanbanSelectAllEnabled) {
    suggestableFrequentlyUsed = suggestableFrequentlyUsed.filter(([key]) =>
      !DESTRUCTIVE_COMMAND_MODES.includes(canonicalCommands.get(key)!.commandMode));
  }
  const topCommands = suggestableFrequentlyUsed
    .sort((left, right) =>
        getHTCFrecencyScore(right[1].frequency, right[1].lastUsedAt, now)
        - getHTCFrecencyScore(left[1].frequency, left[1].lastUsedAt, now)
    )
    .slice(0, 5)
    .map(([key, command]) => ({
      ...canonicalCommands.get(key)!, frequency: command.frequency, lastUsedAt: command.lastUsedAt,
    }));
  const getStartedCommands = ["createTask", "createTaskWithAiWriter", "inviteBoard", "createBoard", "addColumn"].flatMap((key) => {
    const command = canonicalCommands.get(key);
    return command ? [command] : [];
  });
  const rankedCommandGroups = selectedTasksFirst ? commandGroups : topCommands.length > 0
    ? [{ group: "Frequently used", commandLists: topCommands }, ...commandGroups]
    : getStartedCommands.length > 0
      ? [{ group: "Get started", commandLists: getStartedCommands }, ...commandGroups]
      : commandGroups;
  const mobileGroups = getMobileCommandGroups(rankedCommandGroups, isMobile);
  const rankedGroups = pageActions
    ? [{
        group: `This page (Version ${pageActions.version})`,
        commandLists: [{
          key: "deletePage", name: "Delete page", commandMode: CommandMode.Command,
          keywords: "delete remove archive page",
        }],
      }, ...mobileGroups]
    : mobileGroups;
  if (selectedTasksFirst) {
    const bulkGroup = rankedGroups.find((group) =>
      group.commandLists.some((command) => command.key === "bulkMoveToColumn"),
    );
    if (bulkGroup) return [bulkGroup, ...rankedGroups.filter((group) => group !== bulkGroup)];
  }
  return pinCommentActions ? pinCommentGroupFirst(rankedGroups) : rankedGroups;
}
