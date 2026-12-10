import { CommandMode } from "@/models/enums";
import { CommandGroup } from "./HTCTypes";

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
