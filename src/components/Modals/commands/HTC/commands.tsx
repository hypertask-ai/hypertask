import { useThemeVisibility } from "@/hooks/useThemeVisibility";
import { HTPR_7859_REMOVE_IMAGE_GENERATION_FLAG } from "@/lib/flags/definitions/htpr-7859-remove-image-generation";
import { HTPR_7907_COLUMN_ARCHIVE_FLAG } from "@/lib/flags/definitions/htpr-7907-column-archive";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_8829_CTRLJ_PLUS_COMPOSER_FLAG } from "@/lib/flags/definitions/htpr-8829-ctrlj-plus-composer";
import { HTPR_8931_CTRLK_INTEGRATED_TABS_FLAG } from "@/lib/flags/definitions/htpr-8931-ctrlk-integrated-tabs";
import { HTPR_8945_CTRL_TAB_PALETTE_FLAG } from "@/lib/flags/definitions/htpr-8945-ctrl-tab-palette";
import { HTPR_8943_CTRLK_TABS_ON_TOP_FLAG } from "@/lib/flags/definitions/htpr-8943-ctrlk-tabs-on-top";
import { HTPR_8947_CTRLK_NO_FOOTER_FLAG } from "@/lib/flags/definitions/htpr-8947-ctrlk-no-footer";
import { HTPR_8954_CTRLK_FILLED_SEARCH_FLAG } from "@/lib/flags/definitions/htpr-8954-ctrlk-filled-search";
import { HTPR_8055_FLOATING_ELEVATION_FLAG } from "@/lib/flags/definitions/htpr-8055-floating-elevation";
import { HTPR_8991_RIGHT_COLUMN_FLAG } from "@/lib/flags/definitions/htpr-8991-right-column";
import { HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG } from "@/lib/flags/definitions/htpr-9686-hide-left-sidebar";
import { isRailHiddenOnPage, LEFT_SIDEBAR_KEY, LEFT_SIDEBAR_TOGGLE_EVENT, leftSidebarCommandName } from "@/lib/leftSidebar";
import {
  ADD_FIELD_COMMAND_PREFIX,
  ADD_FIELD_EVENT,
  type AddFieldEventDetail,
  type AddFieldPalettePayload,
} from "@/lib/taskDetail/rightColumnFields";
import { HTPR_8971_CARD_SETTINGS_FLAG } from "@/lib/flags/definitions/htpr-8971-card-settings";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CommandMode } from "@/models/enums";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useRecoilState, useRecoilValue, useSetRecoilState } from "@/lib/state";
import {
  aiChatPendingPromptAtom,
  boardLayoutAtom,
  calendarSettingsAtom,
  currentProjectAtom,
  frequentlyUsedHTCAton,
  tableTitleWrapAtom,
  showCommandsAtom,
} from "@/store";
import { pageCommandGroups, pageCreationTarget } from "@/lib/pages/commands";
import { requestPagesIntent, ticketSurface } from "@/lib/pages/intents";
import { currentPageActionsAtom } from "@/store/currentPageActions";
import { usePathname, useRouter } from "next/navigation";
import { HTPR_7309_PAGES_SCREENS_FLAG } from "@/lib/flags/definitions/htpr-7309-pages-screens";
import { HTPR_7298_STANDALONE_PAGES_FLAG } from "@/lib/flags/definitions/htpr-7298-standalone-pages";
import { HTPR_8241_PAGES_INTENT_HOLD_FLAG } from "@/lib/flags/definitions/htpr-8241-pages-intent-hold";
import { Search, Sparkles } from "lucide-react";
import { ModalBody } from "reactstrap";
import styles from "@/styles/linksModal.module.scss";
import { CommandGroup, ICommandList } from "./HTCTypes";
import CommandGroups from "./CommandGroup";
import useHTC from "@/hooks/MultiPages/HTC/useHTC";
import type { CommandFocusProxy } from "@/components/commandTypes";
import { HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG, HTPR_7547_SEARCH_LAZY_CLOSED_FLAG, HTPR_7656_CTRLJ_SKILL_MENU_FLAG , HTPR_7939_GROK_GEMINI4_MODELS_FLAG , HTPR_6936_ASK_AI_FULLSCREEN_FLAG , HTPR_7307_CTRLJ_FOOTER_CLICKABLE_FLAG, HTPR_7328_ROUNDED_THEME_FLAG, HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG ,
  GOOGLE_CALENDAR_FLAG,
  HTPR_7260_KANBAN_SELECT_ALL_FLAG,
  HTPR_6868_TICKET_PREFIX_FLAG,
} from "@/lib/flags/keys";
import { HTPR_7515_CONNECT_GITHUB_PER_BOARD_FLAG } from "@/lib/flags/definitions/htpr-7515-connect-github-per-board";
import { ModalContainerCustom, ModalHintBar, ModalInput } from "@/components/Common/CommonModalComponents";
import useHypertasksRecoilStates from "@/hooks/RecoilRoot/useHypertasksRecoilStates";
import {
  getAllCommands,
  getBoardMenuCommands,
  getMobileCommandGroups,
} from "./AllCommands";
import { withCardSettingsCommand } from "./cardSettingsCommand";
import { pinCommentGroupFirst } from "@/lib/htc/pinCommentGroupFirst";
import {
  getActiveEmptySectionSettingFromProject,
  getActiveStalenessFromProject,
} from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import TutorialTooltip from "@/components/PageComponents/Interactive-Onboarding/Components/TutorialTip";
import { IAllCommands, IProject } from "@/models/model";
import { useTourContext } from "@/lib/contexts/TourContext";
import {
  getHTCFrecencyScore,
  recordHTCCommandUsage,
} from "./htcFrecency";
import { findCommandPosition } from "./commandSelection";
import type { CommandIdentity } from "./commandSelection";
import { useGetAllProjectsMinimal } from "@/hooks/MultiPages/useGetAllProjectsMinimal";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { MobileBottomSheet } from "@/components/Modals/Sheets";
import { HTPR_7732_BASETEN_BYOK_FLAG } from "@/lib/flags/definitions/htpr-7732-baseten-byok";
import { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG } from "@/lib/flags/definitions/htpr-8049-always-use-this-key";
import { useFlag } from "@/hooks/useFlag";
import { buildFullScreenChatPath } from "@/lib/aiChatDisplayMode";
import { INBOX_TRIAGE_PROMPT } from "@/lib/ai/prompts/inboxTriage";
import { HTPR_8044_TRIAGE_INBOX_FLAG } from "@/lib/flags/definitions/htpr-8044-triage-inbox";
import { HTPR_8025_REACTIVE_COMMAND_SEARCH_FLAG } from "@/lib/flags/definitions/htpr-8025-reactive-command-search";
import { HTPR_8015_AMOLED_MODE_OUTLINE_FLAG } from "@/lib/flags/definitions/htpr-8015-amoled-mode-outline";
import { HTPR_7724_BLOCKER_COMMENT_FLAG } from "@/lib/flags/definitions/htpr-7724-blocker-comment";
import { HTPR_7891_PALETTE_SHARE_KEY_LABELS_FLAG } from "@/lib/flags/definitions/htpr-7891-palette-share-key-labels";
import { SettingsScopeTabs } from "../../Settings/SettingsScopeTabs";
import Tooltip from "@/components/Common/Tooltip";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { getShortcutDisplay } from "@/lib/utils/keyboardShortcuts";
import ComposeTaskWriter from "./ComposeTaskWriter";
import { myTasksRoute } from "@/lib/constants/constants";
import { boardCommands as getBoardCommands } from "./domains/boardCommands";

type Props = {
  handleAction?: (mode?: CommandMode, action?: string) => void;
  isOpen:boolean;
  isDemo?:boolean
  isInteractive?:boolean
  callback?:any;
  contextOptions?: IAllCommands;
  showByokApiKeys?: boolean;
  appShellRailOn?: boolean;
  scope?: "board" | "add-field";
  focusProxy?: CommandFocusProxy;
};

const DESTRUCTIVE_COMMAND_MODES = [CommandMode.DeleteBoard, CommandMode.DeleteColumn];

const useCardSettingsCommands = (
  commandGroups: CommandGroup[],
  context: IAllCommands["context"] | null,
) => useMemo(() => withCardSettingsCommand(commandGroups, context), [commandGroups, context]);

const Commands = (props: Props) => {
  const {
    handleAction,
    isOpen,
    isDemo,
    isInteractive,
    callback,
    contextOptions,
    showByokApiKeys,
    appShellRailOn,
    scope,
    focusProxy,
  } = props;
  const removeImageGeneration = useFlag(HTPR_7859_REMOVE_IMAGE_GENERATION_FLAG);
  const floatingElevation = useFlag(HTPR_8055_FLOATING_ELEVATION_FLAG);
  const plusComposerEnabled = useFlag(HTPR_8829_CTRLJ_PLUS_COMPOSER_FLAG);
  const tabPaletteCycle = useFlag(HTPR_8945_CTRL_TAB_PALETTE_FLAG);
  const integratedTabsFlag = useFlag(HTPR_8931_CTRLK_INTEGRATED_TABS_FLAG);
  const tabsOnTopFlag = useFlag(HTPR_8943_CTRLK_TABS_ON_TOP_FLAG);
  const noFooterFlag = useFlag(HTPR_8947_CTRLK_NO_FOOTER_FLAG);
  const filledSearchFlag = useFlag(HTPR_8954_CTRLK_FILLED_SEARCH_FLAG);
  const rightColumnFlag = useFlag(HTPR_8991_RIGHT_COLUMN_FLAG);
  const hideLeftSidebar = useFlag(HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG);
  const columnArchiveEnabled = useFlag(HTPR_7907_COLUMN_ARCHIVE_FLAG);
  const triageInboxFlag = useFlag(HTPR_8044_TRIAGE_INBOX_FLAG);
  const safeInboxBatches = useFlag("htpr-8045-inbox-batches");
  const freshChatHandoff = useFlag(HTPR_6936_ASK_AI_FULLSCREEN_FLAG);
  const triageInboxEnabled = triageInboxFlag && safeInboxBatches && freshChatHandoff && !isDemo && !isInteractive;
  const setAiChatPendingPrompt = useSetRecoilState(aiChatPendingPromptAtom);
  const kanbanSelectAllEnabled = useFlag(HTPR_7260_KANBAN_SELECT_ALL_FLAG);
  let selectedTasksFirst = false;
  if (kanbanSelectAllEnabled && contextOptions?.kanbanSelectAllEnabled && contextOptions.bulkSelectionCount) {
    selectedTasksFirst = true;
  }
  const ctrlJSkillMenuFlag = useFlag(HTPR_7656_CTRLJ_SKILL_MENU_FLAG);
  let skillMenuOwnsKeys = false;
  if (ctrlJSkillMenuFlag) skillMenuOwnsKeys = true;
  const isApple = useDeviceContext();
  const lazyClosedCommands = useFlag(HTPR_7547_SEARCH_LAZY_CLOSED_FLAG);
  const composeEnabled = !props.isDemo && !props.isInteractive;
  const newTaskWindow = composeEnabled;
  const [showCommands, setShowCommands] = useRecoilState(showCommandsAtom);
  const isCompose = composeEnabled && showCommands.paletteTab === "compose";
  const composeProjectRef = useRef<IProject | undefined>(undefined);
  const composeOnCreatedRef = useRef<(() => void | Promise<void>) | undefined>(undefined);
  if (!showCommands.show) {
    composeProjectRef.current = undefined;
    composeOnCreatedRef.current = undefined;
  } else if (showCommands.composeProject || showCommands.composeOnCreated) {
    composeProjectRef.current = showCommands.composeProject;
    composeOnCreatedRef.current = showCommands.composeOnCreated;
  }
  const [writing, setWriting] = useState(false);
  const { resetShowCommands } = useHypertasksRecoilStates()
  const isMobile = useContext(MobileViewContext);
  const { endTour } = useTourContext();
  const inputRef = useRef<HTMLInputElement>(null);
  const [boardLayout] = useRecoilState(boardLayoutAtom);
  const [frequentlyUsed, setFrequentlyUsed] = useRecoilState(frequentlyUsedHTCAton);
  const [, setTableTitleWrap] = useRecoilState(tableTitleWrapAtom);
  const calendarSettings = useRecoilValue(calendarSettingsAtom);
  const pathname = usePathname();
  const router = useRouter();
  const refreshSearchOnCommandsChange = useFlag(HTPR_8025_REACTIVE_COMMAND_SEARCH_FLAG);
  const cardSettings = useFlag(HTPR_8971_CARD_SETTINGS_FLAG);
  const amoledModeOutline = useFlag(HTPR_8015_AMOLED_MODE_OUTLINE_FLAG);
  const pagesEnabled = useFlag(HTPR_7309_PAGES_SCREENS_FLAG);
  const standalonePages = useFlag(HTPR_7298_STANDALONE_PAGES_FLAG);
  const pagesIntentHold = useFlag(HTPR_8241_PAGES_INTENT_HOLD_FLAG);
  const onCalendar = !!pathname?.startsWith("/calendar");
  const onAgentChat = !!pathname?.startsWith("/agents/chat");
  const onMyTasks = !!pathname?.startsWith(myTasksRoute);
  const ticketPrefixEnabled = useFlag(HTPR_6868_TICKET_PREFIX_FLAG);
  const blockerCommentFlag = useFlag(HTPR_7724_BLOCKER_COMMENT_FLAG);
  let blockerCommentEnabled = false;
  if (blockerCommentFlag) blockerCommentEnabled = true;
  const shareKeyLabels = useFlag(HTPR_7891_PALETTE_SHARE_KEY_LABELS_FLAG);
  const visibility = useThemeVisibility();
  const roundedEnabled = useFlag(HTPR_7328_ROUNDED_THEME_FLAG);
  const graphite2Enabled = useFlag(HTPR_8054_GRAPHITE_2_FLAG);
  const clickableComposeFooter = useFlag(HTPR_7307_CTRLJ_FOOTER_CLICKABLE_FLAG);
  const aiChatOpenSwitchesEnabled = useFlag(HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG);
  let aiChatAutoOpenCommandName = "";
  if (aiChatOpenSwitchesEnabled) aiChatAutoOpenCommandName = "Settings: AI chat auto-open";
  const keepAiChatClosedEnabled = useFlag(HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG);
  let keepAiChatClosedKeywords = "";
  if (keepAiChatClosedEnabled) keepAiChatClosedKeywords = "keep ai chat closed always";
  const getThemeCommands = useCallback(
    (options?: IAllCommands) => getAllCommands(options, options?.kanbanSelectAllEnabled, roundedEnabled && !isMobile, keepAiChatClosedKeywords, aiChatAutoOpenCommandName, blockerCommentEnabled, shareKeyLabels, removeImageGeneration, graphite2Enabled, visibility),
    [roundedEnabled, isMobile, keepAiChatClosedKeywords, aiChatAutoOpenCommandName, blockerCommentEnabled, shareKeyLabels, removeImageGeneration, graphite2Enabled, visibility]
  );
  const getLegacyCommands = useCallback(
    (options?: IAllCommands) => getAllCommands(options, options?.kanbanSelectAllEnabled, false, keepAiChatClosedKeywords, aiChatAutoOpenCommandName, blockerCommentEnabled, shareKeyLabels, removeImageGeneration),
    [keepAiChatClosedKeywords, aiChatAutoOpenCommandName, blockerCommentEnabled, shareKeyLabels, removeImageGeneration]
  );
  let getCommands = getLegacyCommands;
  if (roundedEnabled || graphite2Enabled || visibility.restore || !visibility.loaded) getCommands = getThemeCommands;
  const excludeTicketPrefixCommand = useCallback(
    (command: ICommandList) => command.key !== "settingsBoardTicketPrefix",
    []
  );
  const includeTicketPrefixCommand = useCallback(() => true, []);
  let isTicketPrefixCommandVisible = excludeTicketPrefixCommand;
  if (ticketPrefixEnabled) {
    isTicketPrefixCommandVisible = includeTicketPrefixCommand;
  }
  const buildId = process.env.NEXT_PUBLIC_BUILD_ID?.slice(0, 7) || "dev";
  const buildTime = new Date(process.env.NEXT_PUBLIC_BUILD_TIME || "");
  const buildTimeLabel = buildId !== "dev" && !Number.isNaN(buildTime.getTime())
    ? `${buildTime.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${buildTime.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })}`
    : "";
  const basetenByokEnabled = useFlag(HTPR_7732_BASETEN_BYOK_FLAG);
  let hiddenBasetenCommandKey: string | undefined;
  if (!basetenByokEnabled) hiddenBasetenCommandKey = "settingsApiKeysBasetenApiKey";
  const alwaysUseThisKeyEnabled = useFlag(HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG);
  let hiddenAlwaysUseCommandKey: string | undefined;
  if (!alwaysUseThisKeyEnabled) hiddenAlwaysUseCommandKey = "settingsApiKeysAlwaysUseThisKey";
  const grokGemini4Enabled = useFlag(HTPR_7939_GROK_GEMINI4_MODELS_FLAG);
  let hiddenXaiCommandKeys = "";
  if (!grokGemini4Enabled) hiddenXaiCommandKeys = "settingsApiKeysXaiApiKey settingsAiModelsXai";
  const githubConnectEnabled = useFlag(HTPR_7515_CONNECT_GITHUB_PER_BOARD_FLAG);
  let hiddenGithubCommandKey: string | null = "settingsGithub";
  if (githubConnectEnabled) hiddenGithubCommandKey = null;
  const googleCalendarSettingsEnabled = useFlag(GOOGLE_CALENDAR_FLAG);
  const autoTaskDescriptionsEnabled = useFlag("htpr-6177-auto-task-descriptions");
  const currentPageActions = useRecoilValue(currentPageActionsAtom);
  const pageActions = isMobile && currentPageActions &&
    pathname === `/page/${currentPageActions.publicId}`
    ? currentPageActions
    : null;
  const pinCommentActions = !!contextOptions?.commentOptions;
  const currentProject = useRecoilValue(currentProjectAtom);
  const { data: projects = [] } = useGetAllProjectsMinimal([
    "projectsAllMinimal",
  ]);
  const allCommands_ = useMemo(() => {
    // eslint-disable-next-line react-hooks/purity -- frecency scores are intentionally computed against the render-time clock; memo deps control recompute
    const now = Date.now();
    const layoutCommandName =
      boardLayout === "table" ? "Switch to board layout" : "Switch to table layout";
    const emptyColumnsCommandName =
      getActiveEmptySectionSettingFromProject(currentProject) === "Hidden"
        ? "Show empty board columns"
        : "Hide empty board columns";
    const scoreCommand = (command: ICommandList) => {
      const usage = frequentlyUsed[command.key];
      return getHTCFrecencyScore(usage?.frequency, usage?.lastUsedAt, now);
    };
    const boardCommands = getBoardCommands({
      projects, currentProject, onMyTasks, myTasksViewsEnabled: true,
      myTasksScopesEnabled: true, columnArchiveEnabled,
      context: contextOptions?.context,
    });
    const registryGroups = getCommands({
      context: "Others",
      ...contextOptions,
      triageInboxEnabled,
      appShellRailOn,
      agentChatOn: onAgentChat,
      projectOptions: {
        stalenessEnabled: !!currentProject?.stalenessEnabled,
        stalenessViewEnabled: getActiveStalenessFromProject(currentProject),
        autoArchiveEnabled: currentProject?.autoArchiveAfterDays != null,
      },
      kanbanSelectAllEnabled: kanbanSelectAllEnabled && !!contextOptions?.kanbanSelectAllEnabled,
    }).map((group) => ({
      ...group,
      commandLists: group.commandLists
        .filter(
          (command) =>
            (command.commandMode !== CommandMode.ManageTeamAIAPIKeys ||
              showByokApiKeys) &&
            command.key !== hiddenBasetenCommandKey &&
            command.key !== hiddenAlwaysUseCommandKey &&
            !hiddenXaiCommandKeys.split(" ").includes(command.key) &&
            command.key !== hiddenGithubCommandKey &&
            (command.key !== "settingsCalendarKeepTasksUpdated" || googleCalendarSettingsEnabled) &&
            (command.key !== "settingsTaskPageSuggestDescriptionsFromTaskTitles" || autoTaskDescriptionsEnabled) &&
            isTicketPrefixCommandVisible(command) &&
            (command.commandMode !== CommandMode.ToggleBoardTimeTracking ||
              !!currentProject) &&
            (command.commandMode !== CommandMode.ConfigureTableColumns ||
              boardLayout === "table" ||
              onMyTasks) &&
            (![
              CommandMode.ToggleCalendarWeekends,
              CommandMode.CalendarWeekStartsMonday,
              CommandMode.CalendarWeekStartsSunday,
            ].includes(command.commandMode) ||
              onCalendar)
        )
        .map((command) => {
          if (command.commandMode === CommandMode.ToggleBoardLayout) {
            return { ...command, name: layoutCommandName };
          }
          if (command.commandMode === CommandMode.ToggleEmptyColumns) {
            return { ...command, name: emptyColumnsCommandName };
          }
          if (command.commandMode === CommandMode.ToggleBoardTimeTracking) {
            return {
              ...command,
              name: currentProject?.timeTrackingEnabled
                ? "Turn off time tracking for this board"
                : "Turn on time tracking for this board",
            };
          }
          if (command.commandMode === CommandMode.ToggleCalendarWeekends) {
            return { ...command, name: calendarSettings.showWeekends ? "Hide weekends" : "Show weekends" };
          }
          return command;
        }),
    }));
    registryGroups.find((group) => group.group === "Board")?.commandLists.push({
      key: "toggleTableTitleWrap",
      name: "Toggle title wrap (table view)",
      commandMode: CommandMode.Command,
      keywords: "table title wrap truncate multiline single line",
    });
    if (hideLeftSidebar && appShellRailOn && !isMobile) registryGroups.find((group) => group.group === "App shell surfaces")?.commandLists.push({
      key: "toggleLeftSidebar", name: leftSidebarCommandName(isRailHiddenOnPage()), keyboard: ["CTRL", LEFT_SIDEBAR_KEY],
      commandMode: CommandMode.Command, keywords: "hide show left sidebar rail navigation full width focus" });
    const boardsInsertIndex = contextOptions?.commentOptions ? 2 : 1;
    const commandGroups = [
      ...registryGroups.slice(0, boardsInsertIndex),
      ...(boardCommands.length > 0
        ? [{ group: "Boards", commandLists: boardCommands }]
        : []),
      ...(pagesEnabled && standalonePages ? pageCommandGroups(pathname) : []),
      ...registryGroups.slice(boardsInsertIndex),
    ].map((group) => ({
      ...group,
      commandLists:
        (pinCommentActions && group.group === "Comment") ||
        (selectedTasksFirst && group.commandLists.some((command) => command.key === "bulkMoveToColumn"))
          ? group.commandLists
          : [...group.commandLists].sort(
              (left, right) => scoreCommand(right) - scoreCommand(left)
            ),
    }));
    if (contextOptions?.context === "Task" && !selectedTasksFirst) {
      const taskGroups = getMobileCommandGroups(commandGroups, isMobile);
      return pinCommentActions
        ? pinCommentGroupFirst(taskGroups)
        : taskGroups;
    }

    const canonicalCommands = new Map(
      commandGroups
        .flatMap((group) => group.commandLists)
        .map((command) => [command.key, command])
    );
    let suggestableFrequentlyUsed = Object.entries(frequentlyUsed)
      .filter(([key]) => canonicalCommands.has(key));
    if (kanbanSelectAllEnabled) {
      suggestableFrequentlyUsed = suggestableFrequentlyUsed.filter(([key]) =>
        !DESTRUCTIVE_COMMAND_MODES.includes(canonicalCommands.get(key)!.commandMode));
    }
    const topCommands = suggestableFrequentlyUsed
      .sort(
        (left, right) =>
          getHTCFrecencyScore(right[1].frequency, right[1].lastUsedAt, now)
          - getHTCFrecencyScore(left[1].frequency, left[1].lastUsedAt, now)
      )
      .slice(0, 5)
      .map(([key, command]) => ({
        ...canonicalCommands.get(key)!,
        frequency: command.frequency,
        lastUsedAt: command.lastUsedAt,
      }));
    const getStartedCommands = [
      "createTask",
      "createTaskWithAiWriter",
      "inviteBoard",
      "createBoard",
      "addColumn",
    ].flatMap((key) => {
      const command = canonicalCommands.get(key);
      return command ? [command] : [];
    });

    const rankedCommandGroups = selectedTasksFirst
      ? commandGroups
      : topCommands.length > 0
      ? [{ group: "Frequently used", commandLists: topCommands }, ...commandGroups]
      : getStartedCommands.length > 0
        ? [{ group: "Get started", commandLists: getStartedCommands }, ...commandGroups]
        : commandGroups;

    const mobileGroups = getMobileCommandGroups(rankedCommandGroups, isMobile);
    const rankedGroups = pageActions
      ? [{
          group: `This page (Version ${pageActions.version})`,
          commandLists: [{
            key: "deletePage",
            name: "Delete page",
            commandMode: CommandMode.Command,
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
    return pinCommentActions
      ? pinCommentGroupFirst(rankedGroups)
      : rankedGroups;
  }, [
    columnArchiveEnabled,
    triageInboxEnabled,
    appShellRailOn, hideLeftSidebar,
    kanbanSelectAllEnabled,
    selectedTasksFirst,
    boardLayout,
    calendarSettings.showWeekends,
    contextOptions,
    getCommands,
    pinCommentActions,
    pageActions,
    pagesEnabled,
    standalonePages,
    pathname,
    hiddenGithubCommandKey,
    googleCalendarSettingsEnabled,
    hiddenBasetenCommandKey,
    hiddenAlwaysUseCommandKey,
    hiddenXaiCommandKeys,
    autoTaskDescriptionsEnabled,
    currentProject,
    frequentlyUsed,
    isMobile,
    onAgentChat,
    onCalendar,
    onMyTasks,
    projects,
    showByokApiKeys,
    isTicketPrefixCommandVisible,
  ])

  const addFieldPayload = showCommands.payload as AddFieldPalettePayload | undefined;
  const addFieldCommands = useMemo<CommandGroup[]>(
    () => [
      {
        group: "Add field",
        commandLists: (addFieldPayload?.options ?? []).map((option) => ({
          key: `${ADD_FIELD_COMMAND_PREFIX}${option.key}`,
          name: option.label,
          commandMode: CommandMode.Command,
          keywords: `add field set ${option.label}`,
        })),
      },
    ],
    [addFieldPayload],
  );

  const paletteCommands = useCardSettingsCommands(
    allCommands_,
    cardSettings ? contextOptions?.context ?? "Others" : null,
  );
  const emptyQueryCommands = useMemo(() => {
    if (scope !== "board") return paletteCommands;
    return getBoardMenuCommands(paletteCommands, boardLayout);
  }, [paletteCommands, scope, boardLayout]);

  const {
    keyword,
    onKeyChange,
    selectedCommand,
    filterCommands,
    handleCommandSelect, hoveredGroup, setHoveredGroupIndex, setCurrentCommandIndex,
    setSelectedCommand,
  } = useHTC(
    rightColumnFlag && scope === "add-field" ? addFieldCommands : paletteCommands,
    rightColumnFlag && scope === "add-field" ? addFieldCommands : emptyQueryCommands,
    !isMobile,
    refreshSearchOnCommandsChange,
  );
  const hoveredCommand = useRef<CommandIdentity | null>(null);
  const debounceTimeout = useRef<NodeJS.Timeout | null>(null);
  const commandRef = useRef<HTMLDivElement>(null);
  const lastgClick = useRef<number | null>(null);

  const [modal, setModal] = useState<boolean>(isOpen);
  const [first, setfirst] = useState(false);

  const onKeyChangeRef = useRef(onKeyChange);
  onKeyChangeRef.current = onKeyChange;
  const setInputRef = useCallback(
    (input: HTMLInputElement | null) => {
      inputRef.current = input;
      if (!input || (!isMobile && !focusProxy)) return;
      let tries = 0;
      const focusUntilLanded = () => {
        const el = inputRef.current;
        if (!el) return;
        const proxy = focusProxy?.current;
        const transferring = proxy && (document.activeElement === proxy || (tries === 0 && proxy.value));
        const selectionStart = proxy?.selectionStart ?? null;
        const selectionEnd = proxy?.selectionEnd ?? null;
        if (transferring) {
          if (focusProxy.pendingEnter !== proxy.value) delete focusProxy.pendingEnter;
          el.value = proxy.value;
          onKeyChangeRef.current({ target: { value: proxy.value } } as React.ChangeEvent<HTMLInputElement>);
        }
        el.focus({ preventScroll: true });
        if (document.activeElement === el) {
          if (transferring) {
            el.setSelectionRange(selectionStart, selectionEnd);
            proxy.value = "";
          }
          return;
        }
        if (++tries < 30) requestAnimationFrame(focusUntilLanded);
      };
      focusUntilLanded();
    },
    [isMobile, focusProxy]
  );

  useEffect(() => {
    if (!isMobile) inputRef.current?.focus();
    endTour()
  }, []);
  const handleKeyDown = (e: KeyboardEvent) => {
    if (newTaskWindow && e.key === "Tab") return;
    if (isCompose) return;
    if (e.key === "Tab" || e.key === "Escape") {
      e.preventDefault();
      return;
    }

    const selectedPosition = findCommandPosition(
      filterCommands,
      selectedCommand,
      hoveredGroup,
    );
    if (!selectedPosition) return;

    const {
      groupIndex: selectedGroupIndex,
      commandIndex: selectedCommandIndex,
    } = selectedPosition;
    const selectedGroup = filterCommands[selectedGroupIndex];

    if (e.key === "j" || e.key === "ArrowDown") {
      if (selectedCommandIndex < selectedGroup.commandLists.length - 1) {
        handleCommandSelect(selectedGroupIndex, selectedCommandIndex + 1);
      } else if (selectedGroupIndex < filterCommands.length - 1) {
        handleCommandSelect(selectedGroupIndex + 1, 0);
      }
    }

    if (e.key === "k" || e.key === "ArrowUp") {
      if (selectedCommandIndex > 0) {
        handleCommandSelect(selectedGroupIndex, selectedCommandIndex - 1);
      } else if (selectedGroupIndex > 0) {
        const previousGroup = filterCommands[selectedGroupIndex - 1];
        handleCommandSelect(
          selectedGroupIndex - 1,
          previousGroup.commandLists.length - 1
        );
      }
    }
  };

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    document.activeElement,
    lastgClick.current,
    selectedCommand,
    filterCommands,
    hoveredGroup,
    isCompose,
    newTaskWindow,
  ]);

  const handleMouseEnter = (
    command: ICommandList,
    index: number,
    groupIndex: number,
  ) => {
    hoveredCommand.current = { key: command.key, name: command.name };
    setCurrentCommandIndex(index);
    setHoveredGroupIndex(groupIndex);
    setSelectedCommand(command);
  };

  const handleMouseLeave = () => {
    if (debounceTimeout.current) {
      clearTimeout(debounceTimeout.current);
      debounceTimeout.current = null;
    }

    debounceTimeout.current = setTimeout(() => {
      if (hoveredCommand.current && commandRef.current) {
        (commandRef.current as HTMLDivElement)?.blur();
        hoveredCommand.current = null;
      }
    }, 100);
  };

  const handleMouseMove = () => {
    if (debounceTimeout.current) {
      clearTimeout(debounceTimeout.current);
      debounceTimeout.current = null;
    }

    if (!hoveredCommand.current) return;

    const position = findCommandPosition(
      filterCommands,
      hoveredCommand.current,
      hoveredGroup,
    );
    if (!position) {
      hoveredCommand.current = null;
      setSelectedCommand(null);
      return;
    }

    setCurrentCommandIndex(position.commandIndex);
    setHoveredGroupIndex(position.groupIndex);
    setSelectedCommand(position.command);
  };

  useEffect(() => {
    return () => {
      if (debounceTimeout.current) {
        clearTimeout(debounceTimeout.current);
      }
    };
  }, []);
    
    function updateCommandFrequency(command: ICommandList) {
      if (writing) return;
      if (removeImageGeneration && command.key === "settingsAiFeaturesImageGeneration") return;
      if (!findCommandPosition(filterCommands, command)) return;
      if (isDemo) return callback()
      if(isInteractive) return callback(command)
      if (rightColumnFlag && scope === "add-field" && addFieldPayload &&
          command.key.startsWith(ADD_FIELD_COMMAND_PREFIX)) {
        resetShowCommands();
        const detail: AddFieldEventDetail = {
          taskId: addFieldPayload.taskId,
          key: command.key.slice(ADD_FIELD_COMMAND_PREFIX.length),
        };
        setTimeout(() => window.dispatchEvent(new CustomEvent(ADD_FIELD_EVENT, { detail })), 1);
        return;
      }
      setFrequentlyUsed((previousUsage) =>
        recordHTCCommandUsage(previousUsage, command)
      );
      (document.activeElement as HTMLElement).blur();
      if (pagesEnabled && standalonePages && ["gotoPages", "newPage", "linkPage", "linkPageTicket"].includes(command.key)) {
        resetShowCommands();
        const navigate = async (href: string) => {
          if (currentPageActions && pathname === `/page/${currentPageActions.publicId}`) await currentPageActions.beforeNavigate?.();
          router.push(href);
        };
        switch (command.key) {
          case "gotoPages":
            void navigate(currentProject ? `/pages?project_id=${currentProject.id}` : "/pages");
            break;
          case "newPage":
            const target = pageCreationTarget({ pathname, projectId: currentProject?.id });
            if (target.kind !== "current-surface") void navigate(target.href);
            else if (!pagesIntentHold || !requestPagesIntent("new", ticketSurface(pathname))) window.dispatchEvent(new Event("pages-new-page"));
            break;
          case "linkPage":
            if (!pagesIntentHold || !requestPagesIntent("link", ticketSurface(pathname))) window.dispatchEvent(new Event("pages-link-page"));
            break;
          case "linkPageTicket":
            window.dispatchEvent(new Event("pages-link-ticket"));
            break;
        }
        return;
      }
      if (command.key === "triageInbox") {
        if (triageInboxFlag && safeInboxBatches && freshChatHandoff) {
          resetShowCommands();
          setAiChatPendingPrompt({ query: INBOX_TRIAGE_PROMPT, fullScreen: true });
          router.push(buildFullScreenChatPath(`${window.location.pathname}${window.location.search}${window.location.hash}`));
        }
        return;
      }
      if (command.key === "deletePage") {
        if (!pageActions) return;
        resetShowCommands();
        void pageActions.onDelete();
        return;
      }
      if (command.key === "myTasksScope") {
        resetShowCommands();
        if (onMyTasks) window.dispatchEvent(new Event("my-tasks-scope-picker"));
        return;
      }
      const myTasksPickerEvents: Record<string, string> = {
        myTasksInvolvement: "my-tasks-involvement-picker",
        myTasksSort: "my-tasks-sort-picker",
        myTasksGroup: "my-tasks-group-picker",
      };
      if (myTasksPickerEvents[command.key]) {
        resetShowCommands();
        if (onMyTasks) window.dispatchEvent(new Event(myTasksPickerEvents[command.key]));
        return;
      }
      if (composeEnabled && (command.commandMode === CommandMode.CreateTaskWithAiWriter ||
          (newTaskWindow && command.commandMode === CommandMode.OpenAiTaskWriter))) {
        setShowCommands((previous) => ({ ...previous, paletteTab: "compose" }));
        return;
      }
      if (command.key === "toggleTableTitleWrap") {
        setTableTitleWrap((prev) => !prev);
        resetShowCommands();
        return;
      }
      if (command.key === "toggleLeftSidebar") { resetShowCommands(); if (hideLeftSidebar) window.dispatchEvent(new Event(LEFT_SIDEBAR_TOGGLE_EVENT)); return; }
        setTimeout(() => handleAction?.(command.commandMode, command.payload ?? command.name), 1);
    }

  useEffect(() => {
    if (isCompose || !focusProxy || focusProxy.pendingEnter === undefined ||
        keyword !== focusProxy.pendingEnter || document.activeElement !== inputRef.current ||
        selectedCommand !== (filterCommands[0]?.commandLists[0] ?? null)) return;
    delete focusProxy.pendingEnter;
    if (selectedCommand) updateCommandFrequency(selectedCommand);
  }, [isCompose, keyword, selectedCommand, filterCommands, focusProxy]);

  const toggle = () => {
    if (writing) return;
    setModal(!modal);
    resetShowCommands()
    callback && callback()
  };

  useEffect(() => {
    if (!composeEnabled) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("[data-compose-board-picker-open]")) return;
      if (skillMenuOwnsKeys && document.querySelector("[data-compose-skill-menu-open]")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toggle();
    };
    document.addEventListener("keydown", close, true);
    return () => document.removeEventListener("keydown", close, true);
  }, [composeEnabled, writing, skillMenuOwnsKeys]);
  useEffect(() => {
    if (composeEnabled && !isCompose) inputRef.current?.focus();
  }, [composeEnabled, isCompose]);

  useEffect(() => {
    if (!newTaskWindow) return;
    const switchTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || writing) return;
      if (skillMenuOwnsKeys && document.querySelector("[data-compose-skill-menu-open]")) return;
      const target = event.target as HTMLElement;
      if (!(tabPaletteCycle && !isMobile) && isCompose && target.matches("[data-compose-task-writer] textarea") &&
          document.querySelector("[data-compose-board-chip]")) return;
      const paletteTabOwnsTab = tabPaletteCycle && !isMobile && isCompose &&
        Boolean(target.closest("[data-compose-task-writer]")) &&
        !target.closest("details[open], [data-compose-board-picker-open]");
      if (!paletteTabOwnsTab && !target.matches('#htc-mobile-search, #htc-search, [data-compose-task-writer] textarea, [aria-label="Commands mode"] [role="tab"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setShowCommands((previous) => ({ ...previous, paletteTab: isCompose ? "search" : "compose" }));
    };
    document.addEventListener("keydown", switchTab, true);
    return () => document.removeEventListener("keydown", switchTab, true);
  }, [newTaskWindow, isCompose, writing, setShowCommands, skillMenuOwnsKeys, plusComposerEnabled, tabPaletteCycle, isMobile]);

  const integratedTabs = newTaskWindow && !isMobile && !isDemo && !isInteractive;
  const modeSwitch = !isDemo && !isInteractive ? (
    <div className={integratedTabsFlag && integratedTabs ? (filledSearchFlag && tabsOnTopFlag && !isCompose ? "flex w-full p-2" : "flex w-full border-b border-light-black-border-1 p-2") : "absolute -top-12 left-0 flex w-full justify-center"}>
      <SettingsScopeTabs
        tabs={newTaskWindow ? [
          { id: "search", label: <>Search<Tooltip portal left={0} bottom={-45} text="Search" keyCombination={getShortcutDisplay({ key: 75, modifiers: ["ctrl"], description: "Search" }, isApple)} /></> },
          plusComposerEnabled
            ? { id: "compose", label: <>New Task<Tooltip portal left={0} bottom={-45} text="New Task" keyCombination={getShortcutDisplay({ key: 74, modifiers: ["ctrl"], description: "New Task" }, isApple)} /></> }
            : { id: "compose", className: "text-hypertasks-ai-purple hover:text-hypertasks-ai-purple", label: <><span className="flex items-center gap-2"><Sparkles size={18} strokeWidth={1.75} aria-hidden />New Task</span><Tooltip portal left={0} bottom={-45} text="New Task" keyCombination={getShortcutDisplay({ key: 74, modifiers: ["ctrl"], description: "New Task" }, isApple)} /></> },
        ] : [{ id: "search", label: "Search" }, { id: "compose", label: "Compose" }]}
        activeId={isCompose ? "compose" : "search"}
        onSelect={(paletteTab) => setShowCommands((previous) => ({ ...previous, paletteTab: paletteTab as "search" | "compose" }))}
        ariaLabel="Commands mode"
        disabled={writing}
        buttonClassName="rounded-[4px]"
        className={integratedTabsFlag && integratedTabs ? "flex-none" : `flex-none rounded-[5px] bg-modalBackground p-1 ${amoledModeOutline ? "[outline:var(--outline-floating-panel)]" : ""}`}
      />
    </div>
  ) : null;
  const compose = composeEnabled ? <ComposeTaskWriter active={isCompose} focusProxy={lazyClosedCommands || focusProxy?.compose ? focusProxy : undefined} destinationProject={newTaskWindow ? composeProjectRef.current : undefined} onBusyChange={setWriting} onSearch={clickableComposeFooter ? () => setShowCommands((previous) => ({ ...previous, paletteTab: "search" })) : undefined} onClose={clickableComposeFooter ? toggle : undefined} onCreated={async () => {
    if (newTaskWindow && isMobile) await composeOnCreatedRef.current?.();
    else if (newTaskWindow) composeOnCreatedRef.current?.();
    resetShowCommands();
  }} /> : null;

  const searchInput = (
    <div className="flex items-center gap-2.5 rounded-[4px] px-4 ring-1 ring-inset ring-hypertasks-purple">
      <Search strokeWidth={1.75} size={16} className="shrink-0 text-text-light-gray" />
      <ModalInput
        ref={setInputRef}
        autoFocus={!isMobile}
        id="htc-mobile-search"
        placeholder={isDemo ? "Press Enter to select" : "Type a command or search"}
        onChange={(event) => {
          if (focusProxy) delete focusProxy.pendingEnter;
          onKeyChange(event);
        }}
        value={keyword}
        onKeyDown={(e) => {
          if (e.key === "Enter" && selectedCommand) {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            updateCommandFrequency(selectedCommand);
          }
        }}
        className="px-0"
        {...(composeEnabled ? { onBlur: undefined } : {})}
      />
    </div>
  );

  const commandGroups = (
    <CommandGroups
      handleMouseMove={handleMouseMove}
      filterCommands={filterCommands.map((paletteGroup) => ({
        ...paletteGroup,
        commandLists: paletteGroup.commandLists.filter((paletteRow) =>
          (!removeImageGeneration || paletteRow.key !== "settingsAiFeaturesImageGeneration") &&
          (!["myTasksInvolvement", "myTasksSort", "myTasksGroup"].includes(paletteRow.key) || onMyTasks)
        ),
      }))}
      selectedCommand={removeImageGeneration && selectedCommand?.key === "settingsAiFeaturesImageGeneration" ? null : selectedCommand}
      handleMouseLeave={handleMouseLeave}
      handleMouseEnter={handleMouseEnter}
      commandRef={commandRef}
      onClickHandler={columnArchiveEnabled ? updateCommandFrequency : (command: ICommandList) => {
        if (command.commandMode !== CommandMode.ArchiveColumn) updateCommandFrequency(command);
      }}
      isMobile={isMobile}
    />
  );

  if (isMobile) {
    return (
      <MobileBottomSheet
        isOpen={modal}
        onClose={toggle}
        ariaLabel="Command center"
        aboveSlot={modeSwitch}
        fullHeight
        contentClassName={isCompose ? "flex flex-col overflow-hidden" : undefined}
        keyboardAware
        bottomSlot={isCompose ? undefined : searchInput}
      >
        {compose}
        {!isCompose && commandGroups}
      </MobileBottomSheet>
    );
  }

  return (
      <ModalContainerCustom
        fade={isDemo ? true : false}
        id="htc"
        isOpen={modal}
        onOpened={() => { setfirst(true); }}
        toggle={toggle}
        autoFocus={false}
        backdrop={isInteractive?false:true}
        keyboard={false}
        className={`paletteModalSizing sm:top-[24%] sm:min-w-[560px] sm:max-h-fit ${styles.links_modal} ${isInteractive ? "relative group" : ""}`}
        modalClassName="pr-[var(--ht-ai-sidebar-width,0px)]"
        contentClassName={cn(
          floatingElevation && "shadow-floating",
          !isDemo && !isInteractive ? "rounded-[5px] overflow-visible" : "rounded-[5px] overflow-hidden",
        )}
      >
        {isInteractive && (
          <TutorialTooltip
            text="Type 'Add board column' or you can use arrow keys for selection."
            top={85}
            left={-200}
            className="w-[189px]"
          />
        )}

        {!(integratedTabsFlag && integratedTabs) && modeSwitch}
        <ModalBody className="  p-0 rounded-[5px]" data-build={buildId}>
          {integratedTabsFlag && integratedTabs && (isCompose || tabsOnTopFlag) && modeSwitch}
          {compose}
          {!isCompose && <>
          <div className={filledSearchFlag && integratedTabsFlag && tabsOnTopFlag && integratedTabs ? "mx-2 flex items-center gap-2.5 rounded-[4px] bg-ai-tiptap px-3" : "flex items-center gap-2.5 border-b border-light-black-border-1 px-4"}>
            <Search strokeWidth={1.75} size={13} className="shrink-0 text-text-light-gray" />
            <ModalInput
               ref={setInputRef}
               autoFocus
               id={newTaskWindow ? "htc-search" : "htc"}
               placeholder={isDemo ? "Press Enter to select" : "Type a command or search"}
               onChange={(event) => {
                 if (focusProxy) delete focusProxy.pendingEnter;
                 onKeyChange(event);
               }}
               value={keyword}
               onKeyDown={(e) => {
                 if (e.key === "Enter" && selectedCommand) {
                   e.preventDefault();
                   e.stopPropagation();
                   e.nativeEvent.stopImmediatePropagation();
                   updateCommandFrequency(selectedCommand);
                 }
               }}
               className="px-0"
               {...(composeEnabled ? { onBlur: undefined } : {})}
            />
          </div>
          {integratedTabsFlag && integratedTabs && !tabsOnTopFlag && modeSwitch}
          {commandGroups}
          {!noFooterFlag && <>
            <ModalHintBar />
            <div data-cmdk-version className="px-4 pb-2 text-micro text-text-light-gray">
              v {buildId}{buildTimeLabel && ` · ${buildTimeLabel}`}
            </div>
          </>}
          </>}
        </ModalBody>
      </ModalContainerCustom>
  );
};

export default Commands;
