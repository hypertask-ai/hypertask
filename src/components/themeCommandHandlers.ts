import { CommandMode } from "@/models/enums";
import type { useCommandsState } from "./useCommandsState";

type ThemeCommandContext = Pick<ReturnType<typeof useCommandsState>, "switchToTheme" | "boardCloseHandler">;

const applyTheme = (theme: Parameters<ThemeCommandContext["switchToTheme"]>[0]) => (context: ThemeCommandContext) => {
  context.switchToTheme(theme);
  context.boardCloseHandler();
};

export const themeCommandHandlers: Partial<Record<CommandMode, (context: ThemeCommandContext) => void>> = {
  [CommandMode.ToggleWhiteTheme]: applyTheme("porcelain"),
  [CommandMode.ToggleAmoledTheme]: applyTheme("amoled"),
  [CommandMode.ToggleRoundedTheme]: applyTheme("rounded"),
  [CommandMode.ToggleDiaTheme]: applyTheme("dia"),
  [CommandMode.ToggleGraphite2Theme]: applyTheme("graphite-2"),
  [CommandMode.ToggleDarkTheme]: applyTheme("graphite"),
  [CommandMode.ToggleSystemTheme]: applyTheme("system"),
};
