import { RAIL_TOGGLE_KEY } from "@/lib/constants/railToggleKey";
import { CommandMode } from "@/models/enums";
import { IAllCommands } from "@/models/model";
import { ICommandList } from "./HTCTypes";

export const getBoardAutomationCommands = (commandOptions: IAllCommands): ICommandList[] => [
  ...(commandOptions.context === "Task" || commandOptions.context === "Kanban"
    ? [
        { key: "toggleFilterValueMatch", name: "Filter values: match any or all", commandMode: CommandMode.ToggleFilterValueMatch, keywords: "filter values match any all labels tags assignees both either" },
      ]
    : []),
  ...(commandOptions.context === "Task" || commandOptions.context === "Kanban"
    ? [
        { key: "toggleStaleness", name: commandOptions.projectOptions?.stalenessEnabled ? "Turn off staleness for this board" : "Turn on staleness for this board", commandMode: CommandMode.ToggleStaleness, keywords: "staleness age time status column comments board toggle" },
        { key: "toggleStalenessView", name: commandOptions.projectOptions?.stalenessViewEnabled ? "Turn off staleness for this view" : "Turn on staleness for this view", commandMode: CommandMode.ToggleStalenessView, keywords: "staleness age view toggle hide show private" },
        { key: "toggleAutoArchive", name: commandOptions.projectOptions?.autoArchiveEnabled ? "Turn off auto-archive for this board" : "Turn on auto-archive for this board (6 months idle)", commandMode: CommandMode.ToggleAutoArchive, keywords: "auto archive stale close old inactive tasks cleanup board" },
        { key: "boardVelocityReport", name: "Board velocity report", commandMode: CommandMode.GotoBoardVelocityReport, keywords: "velocity report metrics analytics throughput speed stats who is active idle stale lead time" },
        { key: "sortByTimeInColumn", name: "Sort by time in column", commandMode: CommandMode.SortByTimeInColumn, keywords: "sort staleness age time status column oldest" },
        { key: "sortByLastComment", name: "Sort by last comment", commandMode: CommandMode.SortByLastComment, keywords: "sort staleness age comment discussion oldest" },
      ]
    : []),
  ...(commandOptions.context === "Kanban"
    ? [
        { key: "autoAssignColumn", name: "Auto-assign for this column", commandMode: CommandMode.AutoAssignColumn, keywords: "auto assign column section member owner default workflow" },
      ]
    : []),
];

export const getBoardManagementCommands = (commandOptions: IAllCommands): ICommandList[] => [
  { key: "inviteBoard", name: "Invite people", commandMode: CommandMode.InviteMember, keywords: "invite share add board member people coworker teammate team collaborate" },
  { key: "manageMembers", name: "Manage members", commandMode: CommandMode.ManageMembers, keywords: "members people remove kick board access permissions manage teammates users" },
  { key: "goToViews", name: "Go to views", keyboard: ["G", null, "V"], commandMode: CommandMode.ShowBoardViews, keywords: "views switch view layout board saved go open apply" },
  { key: "manageViews", name: "Manage views", commandMode: CommandMode.ManageViews, keywords: "views layout" },
  ...(commandOptions.context === "Task" || commandOptions.context === "Kanban"
    ? [
        { key: "createSmartSplit", name: "Add smart split", commandMode: CommandMode.CreateSmartSplit, keywords: "add create smart split ai prompt automatic view label tag", isNew: true },
      ]
    : []),
  { key: "toggleBoardLayout", name: "Switch to table layout", keyboard: ["SHIFT", "T"], commandMode: CommandMode.ToggleBoardLayout, keywords: "table list board kanban layout view" },
  { key: "configureTableColumns", name: "Table columns", commandMode: CommandMode.ConfigureTableColumns, keywords: "columns fields show hide table configure customize" },
  { key: "manageLabels", name: "Manage tags", commandMode: CommandMode.ManageLabels, keywords: "manage tags labels categories board organize create edit delete" },
  { key: "createCustomField", name: "Create custom field…", commandMode: CommandMode.CreateCustomField, keywords: "custom field property add ice score number text date" },
  { key: "manageCustomFields", name: "Manage custom fields…", commandMode: CommandMode.ManageCustomFields, keywords: "custom fields manage rename delete reorder visibility rail table ice score" },
  { key: "toggleEmptyColumns", name: "Hide empty board columns", commandMode: CommandMode.ToggleEmptyColumns, keywords: "empty columns sections hide show toggle blank empty column visibility collapse" },
  ...(commandOptions.searchOptions
    ? []
    : [
        { key: "toggleArchivedOnBoard", name: `${commandOptions.showArchivedOnBoard ? "Hide" : "Show"} archived tasks on board`, keyboard: ["G", null, "X"], commandMode: CommandMode.ToggleArchivedOnBoard, keywords: "show hide toggle archive archived completed tasks board visibility" },
      ]),
  { key: "renameBoard", name: "Rename board", commandMode: CommandMode.EditBoard, keywords: "rename change edit board name title project label update" },
  { key: "copyBoardLink", name: "Copy board join link", commandMode: CommandMode.BoardJoinResetLink, keywords: "copy share board join invite link url access teammates" },
  { key: "resetBoardLink", name: "Reset board join link", commandMode: CommandMode.BoardJoinResetLink, keywords: "reset link regenerate" },
  { key: "manageTeams", name: "Manage boards", commandMode: CommandMode.ManageTeams, keywords: "manage teams boards projects organize switch edit archive delete" },
  { key: "createBoard", name: "Create board", commandMode: CommandMode.NewBoard, keywords: "create add new board project kanban workspace list setup" },
  { key: "boardCreationAssistant", name: "Board creation assistant", commandMode: CommandMode.BoardCreationAssistant, keywords: "generate board ai board create board from prompt assistant wizard describe project starter board" },
  { key: "archiveBoards", name: "Archive board", commandMode: CommandMode.ArchiveBoard, keywords: "archive hide close current board project" },
  { key: "deleteBoard", name: "Delete board", commandMode: CommandMode.DeleteBoard, keywords: "delete remove destroy current board project" },
  { key: "toggleRailExpanded", name: "Collapse / expand sidebar", commandMode: CommandMode.ToggleRailExpanded, keyboard: [RAIL_TOGGLE_KEY], keywords: "collapse expand sidebar rail labels narrow wide toggle show hide" },
  { key: "toggleAppShellRail", name: commandOptions.appShellRailOn ? "Old Hypertask Design" : "New Hypertask Design", commandMode: CommandMode.ToggleAppShellRail, keywords: "rail sidebar shell layout icons left design old new switch" },
];
