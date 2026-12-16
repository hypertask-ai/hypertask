import {
  aiModelOptions,
  AUTO_MODEL_OPTION_ID,
  defaultAiModelOption,
  getAiModelDefinition,
  getAiModelEfforts,
  getAiModelOptionById,
  getDefaultAiModelOptionForPlan,
  isAiModelOptionVisible,
  isGrokGemini4ModelKey,
  isPremiumAiModelDefinition,
  pickAutoAiModelOption,
  preferredAiModelOption,
  toAutoModelOption,
  type AiDefaultModelContext,
  type TAiEffort,
  type TAiModelOption,
} from "@/lib/aiModelOptions";
import { modelSupportsThinkingControl, type TAiThinkingEffort } from "@/lib/aiThinkingPreference";
import type { TAiProviderKey, TByokProviderKey } from "@/lib/aiProviders";
import { modelOptionMatchesForcedKey } from "@/lib/ai/forcedTeamKey";
import { GUEST_DEFAULT_OPTION_ID, isGuestAllowedModelKey } from "@/lib/demo/guestModels";
import { hasHaikuByokProviderFlags, isByokProviderEnabledForSource } from "@/lib/byokSelectedProviderGate";
import type { TeamBillingSnapshot } from "@/lib/deriveCurrentBoardBilling";
import type { TAiModal } from "@/models/AI_Task_writer_model";
import { useEffect, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type SetStateAction } from "react";
import type { ClassNameValue } from "tailwind-merge";
import { useCurrentBoardBilling } from "@/hooks/General/useCurrentBoardBilling";
import { useAiModelPreference } from "@/hooks/General/useAiModelPreference";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import { currentProjectAtom } from "@/store";
import { useRecoilValue } from "@/lib/state";
import { getAiModelPreferenceIds } from "@/lib/aiModelPreferences";
import { aiOptions } from "@/lib/constants/constants";
import { taskWriterDefersModel, taskWriterShowsAuto, withTaskWriterAutoOption } from "@/lib/taskWriterPickerAuto";
import { resolveTaskWriterBoardContext } from "@/lib/ai/taskWriterBoardContext";
import type { IProject } from "@/models/model";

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

export const submenuPositionClasses: Record<SubmenuPlacement, string> = {
  right: "left-[calc(100%+6px)] top-0",
  left: "right-[calc(100%+6px)] top-0",
  above: "bottom-[calc(100%+6px)] right-0",
  below: "top-[calc(100%+6px)] right-0",
  "right-up": "left-[calc(100%+6px)] bottom-0",
  "left-up": "right-[calc(100%+6px)] bottom-0",
};

export type AIModelDropDownListProps = {
  aiSelected: TAiModal | undefined;
  optionCallback: (item: TAiModal) => void;
  currentOptions: TAiModal[];
  className?: ClassNameValue;
  dropDownClassName?: ClassNameValue;
  stackSubmenus?: boolean;
  respectTeamAvailability?: boolean;
  modelTeamId?: string | null;
  modelBilling?: TeamBillingSnapshot | null;
  effortLabelClassName?: ClassNameValue;
  mobileQuickPicker?: boolean;
  visibleModelOptions: TAiModelOption[];
  haiku55Enabled: boolean;
  haikuDefaultEnabled: boolean;
  keyboardNavigation?: boolean;
  onKeyboardClose?: () => void;
  shortcutHint?: string;
  thinkingControls?: boolean;
  calm?: boolean;
};

export type AIModelDropDownButtonProps = Omit<AIModelDropDownListProps, "visibleModelOptions" | "haiku55Enabled" | "haikuDefaultEnabled">;

export type KeyboardNavProps = {
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onClickCapture?: (event: ReactMouseEvent<HTMLDivElement>) => void;
};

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

export function getMenuAlign(left: number, menuWidth: number, viewportWidth: number) {
  return left + menuWidth > viewportWidth - VIEWPORT_GUTTER_PX ? "right" : "left";
}

export function resolveModelPickerState({
  aiSelectedId, autoOption, availableOptions, billing, customEndpointModelId, defaultContext,
  haiku55Enabled, haikuDefaultEnabled, isGuest, respectTeamAvailability, savedModelAuto, thinkingControls,
}: {
  aiSelectedId: string | undefined; autoOption: TAiModal | undefined; availableOptions: TAiModelOption[];
  billing: TeamBillingSnapshot | null | undefined; customEndpointModelId: string | null | undefined;
  defaultContext: AiDefaultModelContext | undefined; haiku55Enabled: boolean; haikuDefaultEnabled: boolean;
  isGuest: boolean; respectTeamAvailability: boolean; savedModelAuto: boolean; thinkingControls: boolean;
}) {
  const freePlan = billing?.storePlanId === "Free";
  const planDefaultOption = getDefaultAiModelOptionForPlan(
    billing?.storePlanId,
    haiku55Enabled
      ? hasHaikuByokProviderFlags(billing?.byokProviderFlags)
      : isByokProviderEnabledForSource(billing?.byokProviderFlags, preferredAiModelOption.source),
    haiku55Enabled,
    haikuDefaultEnabled,
    defaultContext,
  );
  const requestedOption =
    getAiModelOptionById(aiSelectedId, haiku55Enabled) ?? planDefaultOption;
  const fallbackOption =
    (isGuest
      ? availableOptions.find((option) => option.id === GUEST_DEFAULT_OPTION_ID)
      : undefined) ??
    availableOptions.find((option) => option.id === planDefaultOption.id) ??
    pickAutoAiModelOption(availableOptions, haiku55Enabled, {
      ...defaultContext,
      haikuDefaultEnabled,
      plan: billing?.storePlanId,
      hasByok: hasHaikuByokProviderFlags(billing?.byokProviderFlags),
    });
  const selectedOption =
    availableOptions.find((option) => option.id === requestedOption.id) ??
    fallbackOption ??
    (haiku55Enabled ? planDefaultOption : defaultAiModelOption);
  const selectedModel = getAiModelDefinition(selectedOption.modelKey);
  const savedAutoOption = savedModelAuto ? toAutoModelOption(selectedOption) : undefined;
  const autoSelected =
    Boolean(autoOption ?? savedAutoOption) && aiSelectedId === AUTO_MODEL_OPTION_ID;
  const selectedModelLabel = autoSelected
    ? "Auto"
    : selectedOption.source === "custom"
      ? (customEndpointModelId ?? selectedModel?.label)
      : selectedModel?.label;
  const selectedEfforts = getAiModelEfforts(selectedOption.modelKey, availableOptions);
  const thinkingModelSupported =
    thinkingControls && !autoSelected && modelSupportsThinkingControl(selectedOption.modelKey);
  const isByokPlan = respectTeamAvailability && billing?.storePlanId === "BYOK";
  const isProviderEnabled = (source: string) =>
    isByokProviderEnabledForSource(billing?.byokProviderFlags, source);
  const anyListedModelEnabled =
    !isByokPlan ||
    availableOptions.some(
      (option) =>
        !isPremiumAiModelDefinition(getAiModelDefinition(option.modelKey), freePlan) ||
        isProviderEnabled(option.source),
    );
  return {
    freePlan, planDefaultOption, requestedOption, fallbackOption, selectedOption, selectedModel,
    savedAutoOption, autoSelected, selectedModelLabel, selectedEfforts, thinkingModelSupported,
    isByokPlan, isProviderEnabled, anyListedModelEnabled,
  };
}

export function createKeyboardNavProps({
  keyboardNavigation, isOpen, menuRef, onKeyboardClose, setOpen, setSubmenu, triggerRef,
}: {
  keyboardNavigation: boolean; isOpen: boolean;
  menuRef: { current: HTMLDivElement | null }; triggerRef: { current: HTMLButtonElement | null };
  onKeyboardClose?: () => void;
  setOpen: Dispatch<SetStateAction<boolean>>; setSubmenu: Dispatch<SetStateAction<Submenu | null>>;
}): KeyboardNavProps {
  if (!keyboardNavigation) return {};
  return {
    onKeyDown: (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) return;
      if (!isOpen) {
        setOpen(true);
        requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus());
        return;
      }
      if (event.key === "ArrowRight") {
        if (target.getAttribute("aria-expanded") === "false") target.click();
        else return;
      }
      requestAnimationFrame(() => {
        const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? []);
        const index = buttons.indexOf(target);
        const direction = event.key === "ArrowUp" ? -1 : 1;
        buttons[(index + direction + buttons.length) % buttons.length]?.focus();
      });
    },
    onClickCapture: (event) => {
      const target = event.target instanceof Element ? event.target.closest("button") : null;
      if (!target || event.detail !== 0) return;
      if (target === triggerRef.current || target.hasAttribute("aria-expanded")) {
        requestAnimationFrame(() => {
          const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? []);
          const index = buttons.indexOf(target);
          buttons[index + 1]?.focus();
        });
      } else {
        requestAnimationFrame(() => {
          setOpen(false);
          setSubmenu(null);
          onKeyboardClose?.();
        });
      }
    },
  };
}

export function openSubmenuAt({
  nextSubmenu, currentSubmenu, menuElement, setSubmenu, setSubmenuPlacement,
}: {
  nextSubmenu: Submenu;
  currentSubmenu: Submenu | null;
  menuElement: HTMLDivElement | null;
  setSubmenu: Dispatch<SetStateAction<Submenu | null>>;
  setSubmenuPlacement: Dispatch<SetStateAction<SubmenuPlacement>>;
}) {
  if (currentSubmenu === nextSubmenu) {
    setSubmenu(null);
    return;
  }

  const menuRect = menuElement?.getBoundingClientRect();
  if (menuRect) {
    if (window.innerWidth <= 640) {
      setSubmenuPlacement(menuRect.top > 330 ? "above" : "below");
    } else {
      const side = window.innerWidth - menuRect.right >= 226 ? "right" : "left";
      const openUp = window.innerHeight - menuRect.top < 380;
      setSubmenuPlacement(openUp ? `${side}-up` : side);
    }
  }
  setSubmenu(nextSubmenu);
}

export function useSelectedOptionSync({
  enabled, autoSelected, availableOptionsLength, requestedOptionId, selectedOption, optionCallback,
}: {
  enabled: boolean;
  autoSelected: boolean;
  availableOptionsLength: number;
  requestedOptionId: string;
  selectedOption: TAiModelOption;
  optionCallback: (item: TAiModal) => void;
}) {
  useEffect(() => {
    if (!enabled || autoSelected || requestedOptionId === selectedOption.id || availableOptionsLength === 0) return;
    optionCallback(selectedOption);
  }, [autoSelected, availableOptionsLength, enabled, optionCallback, requestedOptionId, selectedOption]);
}

export function useCloseOnOutsideInteraction({
  isOpen, rootRef, triggerRef, keyboardNavigation, onKeyboardClose, setOpen, setSubmenu,
}: {
  isOpen: boolean;
  rootRef: { current: HTMLDivElement | null };
  triggerRef: { current: HTMLButtonElement | null };
  keyboardNavigation: boolean;
  onKeyboardClose?: () => void;
  setOpen: Dispatch<SetStateAction<boolean>>;
  setSubmenu: Dispatch<SetStateAction<Submenu | null>>;
}) {
  useEffect(() => {
    if (!isOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      setSubmenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      setSubmenu(null);
      if (keyboardNavigation) onKeyboardClose?.();
      else triggerRef.current?.focus();
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [isOpen, keyboardNavigation, onKeyboardClose, rootRef, setOpen, setSubmenu, triggerRef]);
}

export function useMobileQuickPickerInitialFocus({
  mobileQuickPicker, isOpen, menuRef,
}: {
  mobileQuickPicker: boolean;
  isOpen: boolean;
  menuRef: { current: HTMLDivElement | null };
}) {
  useEffect(() => {
    if (!mobileQuickPicker || !isOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const selected = menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]');
      const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"]:not([disabled])');
      (selected ?? first)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, menuRef, mobileQuickPicker]);
}

export function useTaskWriterBoardContext(destinationProject: IProject | null | undefined) {
  const openProject = useRecoilValue(currentProjectAtom);
  const openBilling = useCurrentBoardBilling();
  return resolveTaskWriterBoardContext({ destinationProject: destinationProject ?? undefined, openProject, openBilling });
}

export function useTaskWriterPicker(destinationProject: IProject | null | undefined) {
  const { teamId, billing, boardDefaultId } = useTaskWriterBoardContext(destinationProject);
  const preference = useAiModelPreference("taskWriter", { teamId, billing, boardDefaultId });
  const { data: userPreferences } = useGetUserPreferences();
  const [override, setOverride] = useState<{ teamId: typeof teamId; auto: boolean } | null>(null);
  const stored = getAiModelPreferenceIds(userPreferences.aiModelPreferences, "taskWriter", teamId);
  const storedPick = stored.teamScoped ?? stored.global;
  const autoOverride = override?.teamId === teamId ? override.auto : null;
  const autoSettled = preference.teamModelPending ? false : taskWriterShowsAuto(storedPick, preference.usesPlanDefault);
  const showAuto = autoOverride ?? autoSettled;
  const currentAiOption = showAuto ? toAutoModelOption(preference.currentAiOption) : preference.currentAiOption;
  const currentOptions = withTaskWriterAutoOption(aiOptions, preference.currentAiOption);
  const setAiOption = (option: TAiModal) => {
    setOverride({ teamId, auto: option.id === AUTO_MODEL_OPTION_ID });
    preference.setAiOption(option);
  };
  const namedPick = Boolean(storedPick && getAiModelOptionById(storedPick));
  const deferModel = taskWriterDefersModel(preference.teamModelPending, autoOverride, namedPick);
  return { teamId, billing, currentAiOption, setAiOption, currentOptions, deferModel };
}

export function useTaskWriterModel(destinationProject: IProject | null | undefined) {
  const { currentAiOption, deferModel } = useTaskWriterPicker(destinationProject);
  if (deferModel) return undefined;
  return currentAiOption
    ? { id: currentAiOption.id, source: currentAiOption.source }
    : undefined;
}
