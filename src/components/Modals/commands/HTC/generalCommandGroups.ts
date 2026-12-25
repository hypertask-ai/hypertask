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
