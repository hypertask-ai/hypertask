import {
  aiModelOptions,
  getAiModelDefinition,
  isAiModelOptionVisible,
  isGrokGemini4ModelKey,
  type TAiEffort,
  type TAiModelOption,
} from "@/lib/aiModelOptions";
import type { TAiThinkingEffort } from "@/lib/aiThinkingPreference";
import type { TAiProviderKey, TByokProviderKey } from "@/lib/aiProviders";
import { modelOptionMatchesForcedKey } from "@/lib/ai/forcedTeamKey";
import { isGuestAllowedModelKey } from "@/lib/demo/guestModels";

export type Submenu = "model" | "effort";
export type SubmenuPlacement =
  | "right"
  | "left"
  | "above"
  | "below"
  | "right-up"
  | "left-up";

export const MENU_WIDTH_PX = 250;
export const MOBILE_MENU_WIDTH_PX = 210;
export const VIEWPORT_GUTTER_PX = 8;

export const thinkingEffortLabels: Record<TAiThinkingEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

export const effortNotes: Record<TAiEffort, string> = {
  light: "fastest",
  standard: "balanced",
  high: "deep reasoning",
};

export function getMenuModelOptions(
  visibleModelOptions: TAiModelOption[],
  forcedProvider: TByokProviderKey | null,
) {
  const menuModelOptions: TAiModelOption[] = [];
  for (const option of visibleModelOptions) {
    if (!forcedProvider || modelOptionMatchesForcedKey(option, forcedProvider)) {
      menuModelOptions.push(option);
    }
  }
  return menuModelOptions;
}

export function getAvailableModelOptions(
  menuModelOptions: TAiModelOption[],
  {
    listedIds, isGuest, forcedProvider, customEndpoint,
    respectTeamAvailability, enabledProviderSet,
  }: {
    listedIds: Set<string>;
    isGuest: boolean;
    forcedProvider: TByokProviderKey | null;
    customEndpoint: { configured: boolean };
    respectTeamAvailability: boolean;
    enabledProviderSet: Set<TAiProviderKey>;
  },
) {
  return menuModelOptions.filter((option) => {
    if (!listedIds.has(option.id)) return false;
    if (isGuest) return isGuestAllowedModelKey(option.modelKey);
    if (forcedProvider) return option.source !== "custom" || customEndpoint.configured;
    if (option.source === "custom") return customEndpoint.configured;
    if (!respectTeamAvailability) return true;
    const definition = getAiModelDefinition(option.modelKey);
    return Boolean(
      definition &&
        definition.provider !== "custom" &&
        enabledProviderSet.has(definition.provider)
    );
  });
}

export function getVisibleModelOptions(
  grokGemini4Enabled: boolean,
  haikuDefaultEnabled: boolean,
  haiku55Enabled: boolean,
) {
  const gatedModelOptions = grokGemini4Enabled
    ? aiModelOptions
    : aiModelOptions.filter((option) => !isGrokGemini4ModelKey(option.modelKey));
  const ticketModelOptions = gatedModelOptions;
  const visibleModelOptions = haikuDefaultEnabled || haiku55Enabled
    ? ticketModelOptions.filter((option) => isAiModelOptionVisible(option, true, true, true))
    : ticketModelOptions.filter((option) => isAiModelOptionVisible(option, false, true, true));
  return visibleModelOptions;
}
