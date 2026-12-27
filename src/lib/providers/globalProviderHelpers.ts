import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { CommandMode } from "@/models/enums";

export type StartupAccountKey = number | "anonymous";

export const preventEscapeOnCommandModes: CommandMode[] = [
  CommandMode.AICustomInstruction,
];

export const isAiChatToggleShortcut = (
  event: Pick<KeyboardEvent, "keyCode" | "shiftKey">,
  cmdControl: boolean,
  chatOpen: boolean,
  pathname: string | null | undefined,
) =>
  (event.keyCode === KeyCodes.FORWARD_SLASH ||
    ((event.keyCode === KeyCodes.J || event.keyCode === KeyCodes.O) &&
      !chatOpen)) &&
  !pathname?.startsWith("/calendar") &&
  !pathname?.startsWith("/login") &&
  event.shiftKey &&
  cmdControl;
