import { CommandMode } from "@/models/enums";
import { CommandGroup } from "./HTCTypes";

export const inbox: CommandGroup = {
  group: "Inbox",
  commandLists: [
    {
      key: "swipeThroughUnread",
      name: "Swipe through unread",
      commandMode: CommandMode.SwipeThroughUnread,
      keywords: "inbox unread catch up review swipe triage notifications",
    },
    {
      key: "clearInboxToZero",
      name: "Clear inbox to zero",
      commandMode: CommandMode.ClearInboxToZero,
      keywords: "inbox zero clear archive cleanup notifications triage",
    },
    {
      key: "archiveAllReadNotifications",
      name: "Archive all read",
      commandMode: CommandMode.ArchiveAllReadNotifications,
      keywords: "inbox archive read seen notifications clear",
    },
    {
      key: "archiveReactionNotifications",
      name: "Archive reactions",
      commandMode: CommandMode.ArchiveReactionNotifications,
      keywords: "inbox archive reactions emoji notifications clear",
    },
  ],
};

export const teamAndBilling: CommandGroup = {
  group: "Team & billing",
  commandLists: [
    {
      key: "createTeam",
      name: "Create team",
      commandMode: CommandMode.CreateTeam,
      keywords: "create add new team workspace organization group start setup",
    },
    {
      key: "teamSettings",
      name: "Team settings",
      checkOwnerShip: true,
      commandMode: CommandMode.TeamSettings,
      keywords: "team settings preferences configure workspace organization options admin",
    },
    {
      key: "ManageTeamMembers",
      name: "Manage team members",
      checkOwnerShip: true,
      commandMode: CommandMode.ManageTeamMembers,
      keywords: "manage members people team workspace access permissions remove roles admin",
    },
    {
      key: "billing",
      name: "Billing",
      checkOwnerShip: true,
      commandMode: CommandMode.Billing,
      keywords: "billing pricing plans price cost payment invoice upgrade account",
    },
    {
      key: "manageSubscriptions",
      name: "Manage subscription",
      checkOwnerShip: true,
      commandMode: CommandMode.ManageSubscriptions,
      keywords: "subscription plan pricing view downgrade upgrade cancel renew seats",
    },
    {
      key: "manageTeamAIAPIKeys",
      name: "Manage API keys",
      checkOwnerShip: true,
      commandMode: CommandMode.ManageTeamAIAPIKeys,
      keywords: "manage ai api keys credentials providers byok secret token",
    },
  ],
};

export const help: CommandGroup = {
  group: "Help",
  commandLists: [
    {
      key: "shortcuts",
      name: "Keyboard shortcuts",
      keyboard: ["?"],
      commandMode: CommandMode.Shortcut,
      keywords: "keyboard shortcuts hotkeys keybindings commands keys cheatsheet help reference",
    },
    {
      key: "settings",
      name: "Settings",
      keyboard: ["\\"],
      commandMode: CommandMode.Setting,
      keywords: "settings preferences configuration options account application customize setup",
    },
    {
      key: "boardSettings",
      name: "Board settings",
      commandMode: CommandMode.BoardSettings,
      keywords: "board settings preferences configuration options project customize setup",
    },
    {
      key: "helpCenter",
      name: "Help center",
      commandMode: CommandMode.HelpCenter,
      keywords: "help center support docs documentation guide questions answers contact",
    },
    {
      key: "onboardingTour",
      name: "Onboarding tour",
      commandMode: CommandMode.GoToOnboarding,
      keywords: "onboarding tour setup connect ai restart replay redo getting started welcome walkthrough",
    },
    {
      key: "quickTips",
      name: "Quick tips",
      commandMode: CommandMode.QuickTips,
      keywords: "quick tips shortcuts help hints guidance learn keyboard productivity suggestions",
    },
    {
      key: "latestUpdates",
      name: "What's new",
      commandMode: CommandMode.ShowAnnouncements,
      keywords: "whats new latest updates announcements changelog release notes features rocket what is new",
    },
    {
      key: "goToWelcome",
      name: "Welcome tutorial",
      commandMode: CommandMode.GoToWelcome,
      keywords: "welcome tutorial onboarding introduction getting started guide learn walkthrough",
    },
    {
      key: "startKanbanTutorial",
      name: "Start Kanban tutorial",
      commandMode: CommandMode.StartKanbanTutorial,
      keywords: "start kanban tutorial board project walkthrough tour learn onboarding guide",
    },
    {
      key: "startTaskWriterTutorial",
      name: "Start task writer tutorial",
      commandMode: CommandMode.StartTaskWriterTutorial,
      keywords: "start task writer tutorial ai create writing walkthrough tour learn guide",
    },
    {
      key: "generateMcpToken",
      name: "MCP",
      commandMode: CommandMode.GenerateMcpToken,
      keywords: "mcp connect tool integration api token external app protocol",
      isNew: true,
    },
    {
      key: "cliInstall",
      name: "CLI",
      commandMode: CommandMode.CliInstall,
      keywords: "cli terminal command line install npm shell hypertask login",
      isNew: true,
    },
    {
      key: "restApi",
      name: "REST API",
      commandMode: CommandMode.RestApi,
      keywords: "rest api key http curl developer token endpoint integration",
    },
    {
      key: "logout",
      name: "Sign out",
      commandMode: CommandMode.Logout,
      keywords: "logout log out sign off exit account session leave",
    },
  ],
};

export const ai: CommandGroup = {
  group: "AI",
  commandLists: [
    {
      key: "aiChatInterface",
      name: "Chat with AI",
      commandMode: CommandMode.AIChatInterface,
      keywords: "chat ask ai assistant bot conversation answer help discuss",
    },
    {
      key: "pinAiChatOpen",
      name: "Pin AI chat open",
      commandMode: CommandMode.PinAIChatOpen,
      keywords: "pin keep chat open always",
    },
    {
      key: "fullScreenAiChat",
      name: "Open AI chat full screen",
      commandMode: CommandMode.FullScreenAIChat,
      keywords: "full screen chat fullscreen expand ai big large page",
    },
    {
      key: "branchInNewChat",
      name: "Ask AI about this",
      commandMode: CommandMode.BranchInNewChat,
      keywords: "ask ai about this branch new chat context discuss explain",
    },
    {
      key: "toggleAIChatView",
      name: "Switch AI chat mode",
      commandMode: CommandMode.ToggleAIChatView,
      keywords: "switch toggle ai chat mode sidebar floating view layout",
    },
    {
      key: "createAgent",
      name: "Create agent",
      commandMode: CommandMode.CreateAgent,
      keywords: "create add new agent ai assistant automation bot setup",
    },
    {
      key: "manageAgents",
      name: "Manage agents",
      commandMode: CommandMode.ManageAgents,
      keywords: "manage edit delete connect agents ai assistants bots automation",
      isNew: true,
    },
    {
      key: "disabledAgents",
      name: "Disabled agents",
      commandMode: CommandMode.DisabledAgents,
      keywords: "disabled deleted inactive agents ai assistants bots restore enable archived",
    },
    {
      key: "deleteAllChats",
      name: "Delete all chat sessions",
      commandMode: CommandMode.DeleteAllChats,
      keywords: "delete clear erase remove all chats sessions conversations history",
    },
  ],
};

export const appearance: CommandGroup = {
  group: "Appearance",
  commandLists: [
    {
      key: "profilePicture",
      name: "Profile picture",
      commandMode: CommandMode.Setting,
      payload: "general",
      keywords: "profile picture avatar photo image account user upload change remove",
    },
    {
      key: "switchAccount",
      name: "Switch account",
      commandMode: CommandMode.SwitchAccount,
      keywords: "switch add account google login user profile change multi",
    },
    {
      key: "manageFavorites",
      name: "Manage favorites",
      commandMode: CommandMode.ManageFavorites,
      keywords: "manage favorites favourites starred pinned sidebar boards reorder remove organize",
    },
    {
      key: "calendarSettings",
      name: "Calendar settings",
      commandMode: CommandMode.CalendarSettings,
      keywords:
        "calendar options week start monday sunday weekends workdays view",
    },
    {
      key: "toggleCalendarWeekends",
      name: "Show weekends",
      commandMode: CommandMode.ToggleCalendarWeekends,
      keywords: "weekend saturday sunday hide show calendar week",
    },
    {
      key: "calendarWeekStartsMonday",
      name: "Week starts on Monday",
      commandMode: CommandMode.CalendarWeekStartsMonday,
      keywords: "week start monday calendar first day",
    },
    {
      key: "calendarWeekStartsSunday",
      name: "Week starts on Sunday",
      commandMode: CommandMode.CalendarWeekStartsSunday,
      keywords: "week start sunday calendar first day",
    },
    {
      key: "subscribeGoogleCalendar",
      name: "Subscribe in Google Calendar",
      commandMode: CommandMode.SubscribeGoogleCalendar,
      keywords:
        "google calendar subscribe ics ical feed sync export due dates apple outlook",
      isNew: true,
    },
  ],
};

export const snippets: CommandGroup = {
  group: "Snippets",
  commandLists: [
    {
      key: "useSnippet",
      name: "Use snippet",
      keyboard: [";"],
      commandMode: CommandMode.UseSnippet,
      keywords: "snippet insert reusable text template canned response block",
    },
    {
      key: "createSnippet",
      name: "Create snippet",
      commandMode: CommandMode.CreateSnippet,
      keywords: "snippet create add new reusable text template response manage edit delete",
    },
    {
      key: "createSnippetFromDraft",
      name: "Create snippet from draft",
      commandMode: CommandMode.CreateSnippetFromDraft,
      keywords: "snippet create save current draft editor comment description reusable text",
    },
  ],
};
