import { useFlag, useFlagLoaded } from "@/hooks/useFlag";
import { HTPR_7730_DEEPSEEK_FLASH_FAST_FLAG } from "@/lib/flags/definitions/htpr-7730-deepseek-flash-fast";
import { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG } from "@/lib/flags/definitions/htpr-8049-always-use-this-key";
import { HTPR_7939_GROK_GEMINI4_MODELS_FLAG } from "@/lib/flags/keys";
import { HTPR_8207_QWEN_MAX_BYOK_FLAG } from "@/lib/flags/definitions/htpr-8207-qwen-max-byok";
import { forcedByokProvider, modelOptionMatchesForcedKey } from "@/lib/ai/forcedTeamKey";
import { useAiDefaultModelContext } from "@/hooks/useAiDefaultModelContext";
import type { TeamBillingSnapshot } from "@/lib/deriveCurrentBoardBilling";
import { HTPR_7915_AUTO_MODEL_FLAG } from "@/lib/flags/definitions/htpr-7915-auto-model";
import { HTPR_8995_PICKER_AUTO_FLAG } from "@/lib/flags/definitions/htpr-8995-picker-auto";
import { HTPR_9004_THINKING_EFFORT_FLAG } from "@/lib/flags/definitions/htpr-9004-thinking-effort";
import { HTPR_8957_CALM_MODEL_PICKER_FLAG } from "@/lib/flags/definitions/htpr-8957-calm-model-picker";
import { calmModelRows } from "@/lib/aiChat/calmModelPicker";
import {
  AI_THINKING_EFFORTS,
  modelSupportsThinkingControl,
  type TAiThinkingEffort,
} from "@/lib/aiThinkingPreference";
import SettingsToggle from "@/components/Modals/Settings/SettingsToggle";
import { useCurrentBoardBilling } from "@/hooks/General/useCurrentBoardBilling";
import { hasHaikuByokProviderFlags, isByokProviderEnabledForSource } from "@/lib/byokSelectedProviderGate";
import {
  aiModelDefinitions,
  AUTO_MODEL_OPTION_ID,
  toAutoModelOption,
  aiModelOptions,
  isAiModelOptionVisible,
  isGrokGemini4ModelKey,
  isHtpr8207ModelKey,
  defaultAiModelOption,
  getDefaultAiModelOptionForPlan,
  getAiModelDefinition,
  getAiModelEfforts,
  getAiEffortLabel,
  getAiModelOption,
  getAiModelOptionById,
  getMobileAiChatModelLabel,
  getNearestAiModelOption,
  isPremiumAiModelDefinition,
  MOBILE_AI_CHAT_QUICK_MODEL_IDS,
  preferredAiModelOption,
  pickAutoAiModelOption,
  type TAiEffort,
  type TAiModelKey,
  type TAiModelOption,
} from "@/lib/aiModelOptions";
import { AI_PROVIDERS } from "@/lib/aiProviders";
import { useTeamAiProviders } from "@/hooks/useTeamAiProviders";
import { useTeamCustomEndpoint } from "@/hooks/useTeamCustomEndpoint";
import {
  currentProjectAtom,
  selectedSettingsTeamIdAtom,
} from "@/store";
import { getSettingsPath } from "@/components/Modals/Settings/settingsNavigation";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useAiModelPreference, useAiThinkingPreference } from "@/hooks/General/useAiModelPreference";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import { getAiModelPreferenceIds } from "@/lib/aiModelPreferences";
import { taskWriterDefersModel, taskWriterShowsAuto, withTaskWriterAutoOption } from "@/lib/taskWriterPickerAuto";
import { aiOptions } from "@/lib/constants/constants";
import { resolveTaskWriterBoardContext } from "@/lib/ai/taskWriterBoardContext";
import type { IProject } from "@/models/model";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Gauge, RotateCcw } from "lucide-react";
import { ClassNameValue } from "tailwind-merge";
import { useRecoilValue, useSetRecoilState } from "@/lib/state";
import { TAiModal } from "@/models/AI_Task_writer_model";
import { isGuestCookieUser } from "@/lib/demo/isGuestClient";
import {
  GUEST_DEFAULT_OPTION_ID,
  isGuestAllowedModelKey,
} from "@/lib/demo/guestModels";

type Submenu = "model" | "effort";
type SubmenuPlacement =
  | "right"
  | "left"
  | "above"
  | "below"
  | "right-up"
  | "left-up";

const MENU_WIDTH_PX = 250;
const MOBILE_MENU_WIDTH_PX = 210;
const VIEWPORT_GUTTER_PX = 8;

const thinkingEffortLabels: Record<TAiThinkingEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

const effortNotes: Record<TAiEffort, string> = {
  light: "fastest",
  standard: "balanced",
  high: "deep reasoning",
};

const AIModelDropDownList = ({
  optionCallback,
  aiSelected,
  currentOptions,
  className,
  dropDownClassName,
  stackSubmenus = false,
  respectTeamAvailability = true,
  modelTeamId,
  modelBilling,
  effortLabelClassName,
  mobileQuickPicker = false,
  visibleModelOptions,
  haiku55Enabled,
  haikuDefaultEnabled,
  keyboardNavigation = false,
  onKeyboardClose,
  shortcutHint,
  thinkingControls = false,
  calm = false,
}: {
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
}) => {
  const alwaysUseThisKey = useFlag(HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG);
  const deepseekFlashFastLoaded = useFlagLoaded(HTPR_7730_DEEPSEEK_FLASH_FAST_FLAG);
  const grokGemini4Loaded = useFlagLoaded(HTPR_7939_GROK_GEMINI4_MODELS_FLAG);
  const modelFlagsLoaded = (aiSelected?.id !== "deepseek-v4.1-flash-fast" || deepseekFlashFastLoaded) &&
    (!isGrokGemini4ModelKey(aiSelected?.id) || grokGemini4Loaded);
  const quickModelIds = haiku55Enabled
    ? ["claude-haiku-5-5", ...MOBILE_AI_CHAT_QUICK_MODEL_IDS]
    : MOBILE_AI_CHAT_QUICK_MODEL_IDS;
  const [isOpen, setIsOpen] = useState(false);
  const [submenu, setSubmenu] = useState<Submenu | null>(null);
  const [submenuPlacement, setSubmenuPlacement] =
    useState<SubmenuPlacement>("right");
  const [menuAlign, setMenuAlign] = useState<"left" | "right">("left");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const boardBilling = useCurrentBoardBilling();
  const billing = modelBilling === undefined ? boardBilling : modelBilling;
  const currentProject = useRecoilValue(currentProjectAtom);
  const setSettingsTeamId = useSetRecoilState(selectedSettingsTeamIdAtom);
  const resolvedTeamId = modelTeamId ?? currentProject?.teamId;
  const settingsTeamId = resolvedTeamId ? String(resolvedTeamId) : null;
  const scopedBilling =
    resolvedTeamId == null || billing?.teamId === String(resolvedTeamId)
      ? billing
      : null;
  const { enabledProviders, isLoading: providerSettingsLoading, ownKeyOnly } =
    useTeamAiProviders(resolvedTeamId);
  const forcedProvider = alwaysUseThisKey && !ownKeyOnly ? forcedByokProvider(scopedBilling?.byokProviderFlags) : null;
  const menuModelOptions: TAiModelOption[] = [];
  for (const option of visibleModelOptions) {
    if (!forcedProvider || modelOptionMatchesForcedKey(option, forcedProvider)) {
      menuModelOptions.push(option);
    }
  }
  const customEndpoint = useTeamCustomEndpoint(resolvedTeamId);
  const enabledProviderSet = useMemo(
    () => new Set(enabledProviders),
    [enabledProviders]
  );
  const router = useRouter();
  const [isGuest, setIsGuest] = useState(false);
  useEffect(() => setIsGuest(isGuestCookieUser()), []);

  const listedIds = useMemo(
    () => new Set(currentOptions.map((option) => option.id)),
    [currentOptions]
  );
  const listedModelKeys = useMemo(
    () =>
      new Set(
        menuModelOptions
          .filter((option) => listedIds.has(option.id))
          .map((option) => option.modelKey)
      ),
    [listedIds, menuModelOptions]
  );
  const availableOptions = useMemo(
    () =>
      menuModelOptions.filter((option) => {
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
      }),
    [
      customEndpoint.configured,
      enabledProviderSet,
      forcedProvider,
      listedIds,
      menuModelOptions,
      respectTeamAvailability,
      isGuest,
    ]
  );
  const autoFlag = useFlag(HTPR_7915_AUTO_MODEL_FLAG);
  const pickerAutoFlag = useFlag(HTPR_8995_PICKER_AUTO_FLAG);
  const thinkingFlag = useFlag(HTPR_9004_THINKING_EFFORT_FLAG);
  const calmPicker = useFlag(HTPR_8957_CALM_MODEL_PICKER_FLAG);
  const { preference: thinkingPreference, setPreference: setThinkingPreference } = useAiThinkingPreference();
  const autoOption = autoFlag || pickerAutoFlag
    ? currentOptions.find((option) => option.id === AUTO_MODEL_OPTION_ID) ??
      (aiSelected?.id === AUTO_MODEL_OPTION_ID ? aiSelected : undefined)
    : undefined;
  const autoSelected = Boolean(autoOption) && aiSelected?.id === AUTO_MODEL_OPTION_ID;
  const defaultContext = useAiDefaultModelContext(settingsTeamId);
  const freePlan = scopedBilling?.storePlanId === "Free";
  const planDefaultOption = getDefaultAiModelOptionForPlan(
    scopedBilling?.storePlanId,
    haiku55Enabled
      ? hasHaikuByokProviderFlags(scopedBilling?.byokProviderFlags)
      : isByokProviderEnabledForSource(scopedBilling?.byokProviderFlags, preferredAiModelOption.source),
    haiku55Enabled,
    haikuDefaultEnabled,
    defaultContext,
  );
  const requestedOption =
    getAiModelOptionById(aiSelected?.id, haiku55Enabled) ?? planDefaultOption;
  const fallbackOption =
    (isGuest
      ? availableOptions.find((option) => option.id === GUEST_DEFAULT_OPTION_ID)
      : undefined) ??
    availableOptions.find((option) => option.id === planDefaultOption.id) ??
    pickAutoAiModelOption(availableOptions, haiku55Enabled, { ...defaultContext, haikuDefaultEnabled, plan: scopedBilling?.storePlanId, hasByok: hasHaikuByokProviderFlags(scopedBilling?.byokProviderFlags) });
  const selectedOption =
    availableOptions.find((option) => option.id === requestedOption.id) ??
    fallbackOption ??
    (haiku55Enabled ? planDefaultOption : defaultAiModelOption);
  const selectedModel = getAiModelDefinition(selectedOption.modelKey);
  const selectedModelLabel = autoSelected
    ? autoOption?.title
    : selectedOption.source === "custom"
      ? (customEndpoint.modelId ?? selectedModel?.label)
      : selectedModel?.label;
  const selectedEfforts = getAiModelEfforts(
    selectedOption.modelKey,
    availableOptions
  );
  const thinkingModelSupported =
    thinkingControls &&
    !autoSelected &&
    modelSupportsThinkingControl(selectedOption.modelKey);
  const showCalm = Boolean(calm) && calmPicker && !mobileQuickPicker;
  const calmThinking = showCalm && thinkingFlag && thinkingModelSupported;
  const calmCandidates: {
    key: string;
    label: string;
    provider: string;
    priceTier?: 1 | 2 | 3;
  }[] = [];
  if (showCalm) {
    for (const model of aiModelDefinitions) {
      const listed = isGuest
        ? listedModelKeys.has(model.key)
        : availableOptions.some((option) => option.modelKey === model.key);
      if (!listed || model.provider === "custom") continue;
      calmCandidates.push({
        key: model.key,
        label: model.label,
        provider: model.provider,
        priceTier: model.priceTier,
      });
    }
  }
  const calmRows = showCalm ? calmModelRows(AI_PROVIDERS, calmCandidates) : [];

  const isByokPlan =
    respectTeamAvailability && scopedBilling?.storePlanId === "BYOK";
  const isProviderEnabled = (source: string) =>
    isByokProviderEnabledForSource(scopedBilling?.byokProviderFlags, source);
  const anyListedModelEnabled =
    !isByokPlan ||
    availableOptions.some(
      (option) =>
        !isPremiumAiModelDefinition(
          getAiModelDefinition(option.modelKey),
          freePlan,
        ) || isProviderEnabled(option.source),
    );

  const apiKeysHref =
    respectTeamAvailability && settingsTeamId
      ? getSettingsPath("apiKeys")
      : null;
  const pricingHref =
    respectTeamAvailability && settingsTeamId
      ? getSettingsPath("plans")
      : null;
  const selectSettingsTeam = () => {
    if (settingsTeamId) setSettingsTeamId(settingsTeamId);
    setIsOpen(false);
  };

  useEffect(() => {
    if (
      !modelFlagsLoaded ||
      (respectTeamAvailability && providerSettingsLoading) ||
      customEndpoint.isLoading ||
      autoSelected ||
      requestedOption.id === selectedOption.id ||
      availableOptions.length === 0
    ) {
      return;
    }
    optionCallback(selectedOption);
  }, [
    availableOptions.length,
    optionCallback,
    modelFlagsLoaded,
    providerSettingsLoading,
    customEndpoint.isLoading,
    respectTeamAvailability,
    autoSelected,
    requestedOption.id,
    selectedOption,
  ]);

  useEffect(() => {
    if (!isOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
        setSubmenu(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setIsOpen(false);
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
  }, [isOpen, keyboardNavigation, onKeyboardClose]);

  useEffect(() => {
    if (!mobileQuickPicker || !isOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const selected = menuRef.current?.querySelector<HTMLElement>(
        '[role="menuitemradio"][aria-checked="true"]',
      );
      const first = menuRef.current?.querySelector<HTMLElement>(
        '[role="menuitemradio"]:not([disabled])',
      );
      (selected ?? first)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, mobileQuickPicker]);

  const openSubmenu = (nextSubmenu: Submenu) => {
    if (submenu === nextSubmenu) {
      setSubmenu(null);
      return;
    }

    const menuRect = menuRef.current?.getBoundingClientRect();
    if (menuRect) {
      if (window.innerWidth <= 640) {
        setSubmenuPlacement(menuRect.top > 330 ? "above" : "below");
      } else {
        const side =
          window.innerWidth - menuRect.right >= 226 ? "right" : "left";
        const openUp = window.innerHeight - menuRect.top < 380;
        setSubmenuPlacement(openUp ? `${side}-up` : side);
      }
    }
    setSubmenu(nextSubmenu);
  };

  const selectModel = (modelKey: TAiModelKey) => {
    const nextOption = getNearestAiModelOption(
      modelKey,
      thinkingFlag && thinkingModelSupported ? "standard" : selectedOption.effort,
      availableOptions
    );
    if (!nextOption) return;
    optionCallback(nextOption);
    setSubmenu(null);
  };

  const selectThinkingEffort = (effort: TAiThinkingEffort) => {
    setThinkingPreference({ effort });
    setSubmenu(null);
  };

  const selectEffort = (effort: TAiEffort) => {
    const nextOption = getAiModelOption(
      selectedOption.modelKey,
      effort,
      availableOptions
    );
    if (!nextOption) return;
    optionCallback(nextOption);
    setSubmenu(null);
  };

  const keyboardProps = keyboardNavigation ? {
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) return;
      if (!isOpen) {
        setIsOpen(true);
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
    onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => {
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
          setIsOpen(false);
          setSubmenu(null);
          onKeyboardClose?.();
        });
      }
    },
  } : {};

  const submenuPositionClass = {
    right: "left-[calc(100%+6px)] top-0",
    left: "right-[calc(100%+6px)] top-0",
    above: "bottom-[calc(100%+6px)] right-0",
    below: "top-[calc(100%+6px)] right-0",
    "right-up": "left-[calc(100%+6px)] bottom-0",
    "left-up": "right-[calc(100%+6px)] bottom-0",
  }[submenuPlacement];

  if (mobileQuickPicker) {
    return (
      <div ref={rootRef} className="relative shrink-0 text-left">
        <button
          ref={triggerRef}
          type="button"
          aria-label={`Choose AI model. Current: ${getMobileAiChatModelLabel(selectedOption)}`}
          aria-controls="mobile-ai-chat-model-menu"
          aria-expanded={isOpen}
          className={cn(
            "flex h-11 w-11 touch-manipulation items-center justify-center rounded-[4px] text-icon-dark-gray outline-none transition-colors hover:bg-hover-active hover:text-white-black",
            dropDownClassName,
          )}
          onClick={() => {
            if (!isOpen) {
              const left = rootRef.current?.getBoundingClientRect().left;
              if (left != null) {
                setMenuAlign(
                  left + MOBILE_MENU_WIDTH_PX >
                    window.innerWidth - VIEWPORT_GUTTER_PX
                    ? "right"
                    : "left",
                );
              }
            }
            setIsOpen((open) => !open);
          }}
        >
          <Gauge size={20} strokeWidth={1.75} aria-hidden />
        </button>
        {isOpen ? (
          <div
            ref={menuRef}
            id="mobile-ai-chat-model-menu"
            role="menu"
            aria-label="AI model"
            className={cn(
              "absolute bottom-[calc(100%+8px)] z-popup min-w-[210px] rounded-[5px] bg-modalBackground p-1.5 text-dense text-white-black shadow-[0_8px_30px_rgba(0,0,0,0.45)]",
              menuAlign === "right" ? "right-0" : "left-0",
            )}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const rows = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  '[role="menuitemradio"]:not([disabled])',
                ),
              );
              const currentIndex = rows.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const step = event.key === "ArrowDown" ? 1 : -1;
              const nextIndex =
                currentIndex < 0
                  ? 0
                  : (currentIndex + step + rows.length) % rows.length;
              rows[nextIndex]?.focus();
            }}
          >
            <div className="px-2.5 pb-1 pt-1.5 text-micro font-semibold uppercase tracking-[0.08em] text-text-light-gray">
              Model
            </div>
            {autoOption ? (
              <SubmenuRow
                label={autoOption.title}
                selected={autoSelected}
                onClick={() => {
                  optionCallback(autoOption);
                  setIsOpen(false);
                  window.requestAnimationFrame(() => triggerRef.current?.focus());
                }}
              />
            ) : null}
            {quickModelIds.map((quickModelId) => {
              const catalogOption = getAiModelOptionById(quickModelId);
              if (!catalogOption) return null;
              if (forcedProvider && !modelOptionMatchesForcedKey(catalogOption, forcedProvider)) return null;
              const option = availableOptions.find(
                (candidate) => candidate.id === catalogOption.id,
              );
              const definition = getAiModelDefinition(catalogOption.modelKey);
              const isGuestLocked =
                isGuest && !isGuestAllowedModelKey(catalogOption.modelKey);
              const hasCustomerKey =
                !!option && isProviderEnabled(catalogOption.source);
              const isPremiumLocked =
                !isGuest &&
                respectTeamAvailability &&
                isPremiumAiModelDefinition(definition, freePlan) &&
                (scopedBilling?.storePlanId === "Free" ||
                  (scopedBilling?.storePlanId === "BYOK" && !hasCustomerKey));
              const locked = isGuestLocked || isPremiumLocked;
              const disabled = !option && !locked;
              const selected = !autoSelected && selectedOption.id === catalogOption.id;

              return (
                <button
                  key={quickModelId}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={disabled}
                  className={cn(
                    "flex min-h-11 w-full items-center justify-between gap-3 rounded-[4px] px-2.5 py-2 text-left transition-colors hover:bg-hoverCardBackground disabled:cursor-not-allowed disabled:opacity-45",
                    locked && "opacity-45",
                    selected && "font-semibold text-white-black",
                  )}
                  onClick={() => {
                    if (isGuestLocked) {
                      setIsOpen(false);
                      router.push("/login");
                      return;
                    }
                    if (isPremiumLocked) {
                      if (pricingHref) {
                        selectSettingsTeam();
                        router.push(pricingHref);
                      }
                      return;
                    }
                    if (!option) return;
                    optionCallback(option);
                    setIsOpen(false);
                    window.requestAnimationFrame(() => triggerRef.current?.focus());
                  }}
                >
                  <span>{getMobileAiChatModelLabel(catalogOption)}</span>
                  <Check
                    size={15}
                    className={cn(
                      "shrink-0 text-hypertasks-purple",
                      selected ? "opacity-100" : "opacity-0",
                    )}
                    strokeWidth={1.75}
                    aria-hidden
                  />
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={rootRef} {...keyboardProps} data-ai-chat-model={keyboardNavigation || undefined} className="relative inline-block min-w-0 max-w-full text-left">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        title={
          isByokPlan && !anyListedModelEnabled
            ? "Add team API keys to enable AI models"
            : shortcutHint
        }
        className={cn(
          "inline-flex w-full min-w-0 items-center rounded-[4px] px-2 py-1 text-dense leading-normal text-white-black outline-none transition-colors hover:bg-hover-active",
          dropDownClassName
        )}
        onClick={() => {
          if (!isOpen) {
            const rect = rootRef.current?.getBoundingClientRect();
            if (rect) {
              setMenuAlign(
                rect.left + MENU_WIDTH_PX > window.innerWidth - VIEWPORT_GUTTER_PX
                  ? "right"
                  : "left"
              );
            }
          }
          setIsOpen((open) => !open);
          setSubmenu(null);
        }}
      >
        <span className="truncate font-medium">{selectedModelLabel}</span>
        {selectedOption.effort && !autoSelected && !(thinkingFlag && thinkingModelSupported) ? (
          <span
            className={cn(
              "ml-1.5 flex-none text-text-light-gray",
              effortLabelClassName
            )}
          >
            {getAiEffortLabel(selectedOption.modelKey, selectedOption.effort)}
          </span>
        ) : null}
        <ChevronDown size={16}
          className={cn(
            "ml-1 flex-none text-emphasis text-text-light-gray transition-transform",
            isOpen && "rotate-180"
          )}
          strokeWidth={1.75}
        />
      </button>

      {isOpen ? (
        <div
          ref={menuRef}
          data-calm-model-picker={showCalm ? "" : undefined}
          className={cn(
            "absolute top-[calc(100%+6px)] z-50 max-w-[calc(100vw-16px)] rounded-[4px] bg-modalBackground p-1.5 text-dense text-white-black shadow-[0_8px_30px_rgba(0,0,0,0.45)]",
            showCalm ? "w-[300px]" : "w-[250px]",
            menuAlign === "right" ? "right-0" : "left-0",
            className
          )}
        >
          {isByokPlan && !anyListedModelEnabled ? (
            <div
              className="mb-1 border-b border-border-light-gray-thin px-2 py-2 text-micro leading-snug text-amber-200/95"
              role="status"
            >
              <p className="font-medium text-amber-100/90">
                No API keys are enabled for this team.
              </p>
              {apiKeysHref ? (
                <Link
                  href={apiKeysHref}
                  target="_blank"
                  className="mt-1.5 inline-block font-semibold text-[#8c9aea] hover:underline"
                  onClick={selectSettingsTeam}
                >
                  Add API keys →
                </Link>
              ) : null}
            </div>
          ) : null}

          {showCalm ? (
            <div className="flex max-h-[360px] flex-col">
              <div className="min-h-0 overflow-y-auto">
                {autoOption ? (
                  <SubmenuRow
                    label={autoOption.title}
                    selected={autoSelected}
                    marker="auto"
                    onClick={() => {
                      optionCallback(autoOption);
                      setSubmenu(null);
                    }}
                  />
                ) : null}
                {autoOption ? <div className="mx-2 my-1 border-t border-border-light-gray-thin" /> : null}
                {calmRows.map((row) => {
                  const definition = getAiModelDefinition(row.key as TAiModelKey);
                  const option = availableOptions.find((candidate) => candidate.modelKey === row.key);
                  const isGuestLocked = isGuest && !isGuestAllowedModelKey(row.key as TAiModelKey);
                  const hasCustomerKey = !!option && isProviderEnabled(option.source);
                  const isPremiumLocked =
                    !isGuest &&
                    respectTeamAvailability &&
                    isPremiumAiModelDefinition(definition, freePlan) &&
                    (scopedBilling?.storePlanId === "Free" ||
                      (scopedBilling?.storePlanId === "BYOK" && !hasCustomerKey));
                  const locked = isGuestLocked || isPremiumLocked;
                  return (
                    <SubmenuRow
                      key={row.key}
                      label={row.label}
                      note={
                        isGuestLocked
                          ? "Sign up to unlock"
                          : isPremiumLocked
                            ? "Paid plan or BYOK"
                            : undefined
                      }
                      aside={row.providerLabel}
                      priceTier={definition?.priceTier}
                      selected={!autoSelected && definition?.key === selectedOption.modelKey}
                      locked={locked}
                      marker="model"
                      onClick={() => {
                        if (isGuestLocked) {
                          router.push("/login");
                          return;
                        }
                        if (isPremiumLocked) {
                          if (pricingHref) {
                            selectSettingsTeam();
                            router.push(pricingHref);
                          }
                          return;
                        }
                        selectModel(row.key as TAiModelKey);
                      }}
                    />
                  );
                })}
                {customEndpoint.configured ? (
                  <SubmenuRow
                    label={customEndpoint.modelId ?? "Custom endpoint"}
                    aside="Custom"
                    selected={!autoSelected && selectedOption.source === "custom"}
                    marker="model"
                    disabled={isByokPlan && !isProviderEnabled("custom")}
                    onClick={() => selectModel("custom")}
                  />
                ) : null}
              </div>
              {calmThinking ? (
                <div className="mt-1 border-t border-border-light-gray-thin px-1.5 pt-1.5">
                  <SettingsToggle
                    square
                    inputId="ai-model-thinking-toggle"
                    label="Thinking"
                    checked={thinkingPreference.enabled}
                    onChange={() => setThinkingPreference({ enabled: !thinkingPreference.enabled })}
                  />
                  {thinkingPreference.enabled ? (
                    <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1">
                      {AI_THINKING_EFFORTS.map((effort) => (
                        <button
                          key={effort}
                          type="button"
                          data-calm-thinking-effort={effort}
                          aria-pressed={effort === thinkingPreference.effort}
                          className={cn(
                            "rounded-[4px] px-2 py-1",
                            effort === thinkingPreference.effort
                              ? "bg-hoverCardBackground text-white-black"
                              : "text-text-light-gray",
                          )}
                          onClick={() => selectThinkingEffort(effort)}
                        >
                          {thinkingEffortLabels[effort]}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : selectedEfforts.length > 0 && !autoSelected ? (
                <div className="mt-1 flex flex-wrap items-center gap-1 border-t border-border-light-gray-thin px-1.5 pt-1.5">
                  <span className="px-1 text-text-light-gray">Effort</span>
                  {selectedEfforts.map((effort) => (
                    <button
                      key={effort}
                      type="button"
                      data-calm-effort={effort}
                      aria-pressed={effort === selectedOption.effort}
                      className={cn(
                        "rounded-[4px] px-2 py-1",
                        effort === selectedOption.effort
                          ? "bg-hoverCardBackground text-white-black"
                          : "text-text-light-gray",
                      )}
                      onClick={() => selectEffort(effort)}
                    >
                      {getAiEffortLabel(selectedOption.modelKey, effort)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
          <>
          <MenuRow
            label="Model"
            value={selectedModelLabel ?? "Select model"}
            expanded={submenu === "model"}
            onClick={() => openSubmenu("model")}
          />
          {submenu === "model" ? (
            <div
              className={cn(
                "z-10 max-h-[360px] overflow-y-auto rounded-[4px] bg-modalBackground p-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.45)] scrollbar-thin scrollbar-track-transparent scrollbar-thumb-menu-scroll",
                stackSubmenus
                  ? "relative mt-1 w-full"
                  : cn("absolute w-[220px] max-w-[calc(100vw-16px)]", submenuPositionClass)
              )}
            >
              {autoOption ? (
                <SubmenuRow
                  label={autoOption.title}
                  selected={autoSelected}
                  onClick={() => {
                    optionCallback(autoOption);
                    setSubmenu(null);
                  }}
                />
              ) : null}
              {AI_PROVIDERS.map((provider) => {
                const models = aiModelDefinitions.filter(
                  (model) =>
                    model.provider === provider.key &&
                    (isGuest
                      ? listedModelKeys.has(model.key)
                      : availableOptions.some(
                          (option) => option.modelKey === model.key
                        ))
                );
                if (models.length === 0) return null;
                return (
                  <div key={provider.key}>
                    <div className="px-2.5 pb-1 pt-2 text-micro font-semibold uppercase tracking-[0.08em] text-text-light-gray">
                      {provider.label}
                    </div>
                    {models.map((model) => {
                      const option = availableOptions.find(
                        (candidate) => candidate.modelKey === model.key
                      );
                      const isGuestLocked =
                        isGuest && !isGuestAllowedModelKey(model.key);
                      const hasCustomerKey =
                        !!option && isProviderEnabled(option.source);
                      const isPremiumLocked =
                        !isGuest &&
                        respectTeamAvailability &&
                        isPremiumAiModelDefinition(model, freePlan) &&
                        (scopedBilling?.storePlanId === "Free" ||
                          (scopedBilling?.storePlanId === "BYOK" &&
                            !hasCustomerKey));
                      const locked = isGuestLocked || isPremiumLocked;
                      return (
                        <SubmenuRow
                          key={model.key}
                          label={model.label}
                          priceTier={model.priceTier}
                          selected={!autoSelected && model.key === selectedOption.modelKey}
                          locked={locked}
                          note={
                            isGuestLocked
                              ? "Sign up to unlock"
                              : isPremiumLocked
                                ? "Paid plan or BYOK"
                                : undefined
                          }
                          onClick={() => {
                            if (isGuestLocked) {
                              router.push("/login");
                              return;
                            }
                            if (isPremiumLocked) {
                              if (pricingHref) {
                                selectSettingsTeam();
                                router.push(pricingHref);
                              }
                              return;
                            }
                            selectModel(model.key);
                          }}
                        />
                      );
                    })}
                  </div>
                );
              })}
              {customEndpoint.configured ? (
                <div>
                  <div className="px-2.5 pb-1 pt-2 text-micro font-semibold uppercase tracking-[0.08em] text-text-light-gray">
                    Custom
                  </div>
                  <SubmenuRow
                    label={customEndpoint.modelId ?? "Custom endpoint"}
                    selected={!autoSelected && selectedOption.source === "custom"}
                    disabled={isByokPlan && !isProviderEnabled("custom")}
                    onClick={() => selectModel("custom")}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {thinkingFlag && thinkingModelSupported ? (
            <>
              <SettingsToggle
                square
                inputId="ai-model-thinking-toggle"
                label="Thinking"
                checked={thinkingPreference.enabled}
                onChange={() => setThinkingPreference({ enabled: !thinkingPreference.enabled })}
              />
              <MenuRow
                label="Effort"
                value={thinkingEffortLabels[thinkingPreference.effort]}
                expanded={submenu === "effort"}
                disabled={!thinkingPreference.enabled}
                onClick={() => openSubmenu("effort")}
              />
              {submenu === "effort" && thinkingPreference.enabled ? (
                <div
                  className={cn(
                    "z-10 rounded-[4px] bg-modalBackground p-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.45)]",
                    stackSubmenus
                      ? "relative mt-1 w-full"
                      : cn("absolute w-[210px] max-w-[calc(100vw-16px)]", submenuPositionClass)
                  )}
                >
                  {AI_THINKING_EFFORTS.map((effort) => (
                    <SubmenuRow
                      key={effort}
                      label={thinkingEffortLabels[effort]}
                      selected={effort === thinkingPreference.effort}
                      onClick={() => selectThinkingEffort(effort)}
                    />
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          {selectedEfforts.length > 0 && !autoSelected && !(thinkingFlag && thinkingModelSupported) ? (
            <>
              <MenuRow
                label="Effort"
                value={
                  selectedOption.effort
                    ? getAiEffortLabel(
                        selectedOption.modelKey,
                        selectedOption.effort
                      )
                    : "Select effort"
                }
                expanded={submenu === "effort"}
                onClick={() => openSubmenu("effort")}
              />
              {submenu === "effort" ? (
                <div
                  className={cn(
                    "z-10 rounded-[4px] bg-modalBackground p-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.45)]",
                    stackSubmenus
                      ? "relative mt-1 w-full"
                      : cn("absolute w-[210px] max-w-[calc(100vw-16px)]", submenuPositionClass)
                  )}
                >
                  {selectedEfforts.map((effort) => (
                    <SubmenuRow
                      key={effort}
                      label={getAiEffortLabel(selectedOption.modelKey, effort)}
                      note={effortNotes[effort]}
                      selected={effort === selectedOption.effort}
                      onClick={() => selectEffort(effort)}
                    />
                  ))}
                </div>
              ) : null}
            </>
          ) : null}

          <div className="mx-2 my-1 border-t border-border-light-gray-thin" />
          <button
            type="button"
            className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-2 text-left text-text-light-gray transition-colors hover:bg-hoverCardBackground hover:text-white-black disabled:cursor-not-allowed disabled:opacity-45"
            disabled={
              !fallbackOption ||
              (isByokPlan &&
                isPremiumAiModelDefinition(
                  getAiModelDefinition(fallbackOption.modelKey),
                  freePlan,
                ) &&
                !isProviderEnabled(fallbackOption.source))
            }
            onClick={() => {
              const resetOption = autoOption ?? fallbackOption;
              if (resetOption) optionCallback(resetOption);
              setSubmenu(null);
            }}
          >
            <span>Reset to default</span>
            <RotateCcw size={16} className="text-content" strokeWidth={1.75} />
          </button>
          </>
          )}

        </div>
      ) : null}
    </div>
  );
};

function MenuRow({
  label,
  value,
  expanded,
  disabled = false,
  onClick,
}: {
  label: string;
  value: string;
  expanded: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      disabled={disabled}
      className="flex w-full items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-left transition-colors hover:bg-hoverCardBackground disabled:cursor-not-allowed disabled:opacity-45"
      onClick={onClick}
    >
      <span className="flex-none font-semibold">{label}</span>
      <span className="flex min-w-0 items-center gap-1 text-text-light-gray">
        <span className="truncate">{value}</span>
        <ChevronRight size={16} className="flex-none text-emphasis" strokeWidth={1.75} />
      </span>
    </button>
  );
}

function SubmenuRow({
  label,
  note,
  aside,
  priceTier,
  selected,
  disabled = false,
  locked = false,
  marker,
  onClick,
}: {
  label: string;
  note?: string;
  aside?: string;
  priceTier?: 1 | 2 | 3;
  selected: boolean;
  disabled?: boolean;
  locked?: boolean;
  marker?: "auto" | "model";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      data-calm-auto={marker === "auto" ? "" : undefined}
      data-calm-model={marker === "model" ? "" : undefined}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-left transition-colors hover:bg-hoverCardBackground disabled:cursor-not-allowed disabled:opacity-45",
        locked && "cursor-pointer opacity-45"
      )}
      onClick={onClick}
    >
      <span className="min-w-0 truncate">
        {label}
        {note ? (
          <span className="ml-2 font-mono text-micro text-text-light-gray">
            {note}
          </span>
        ) : null}
      </span>
      <span className="flex flex-none items-center gap-2">
        {aside ? <span className="text-text-light-gray">{aside}</span> : null}
        {priceTier ? (
          <span className="font-mono text-micro text-text-light-gray">
            {"$".repeat(priceTier)}
          </span>
        ) : null}
        <Check size={14}
          className={cn(
            "text-micro",
            marker ? "text-white-black" : "text-hypertasks-purple",
            selected ? "opacity-100" : "opacity-0"
          )}
          strokeWidth={1.75}
        />
      </span>
    </button>
  );
}

type AIModelDropDownButtonProps = Omit<
  Parameters<typeof AIModelDropDownList>[0],
  "visibleModelOptions" | "haiku55Enabled" | "haikuDefaultEnabled"
>;

const AIModelDropDownButton = (props: AIModelDropDownButtonProps) => {
  const deepseekFlashFastEnabled = useFlag(HTPR_7730_DEEPSEEK_FLASH_FAST_FLAG);
  const grokGemini4Enabled = useFlag(HTPR_7939_GROK_GEMINI4_MODELS_FLAG);
  const htpr8207ModelsEnabled = useFlag(HTPR_8207_QWEN_MAX_BYOK_FLAG);
  const flagModelOptions = deepseekFlashFastEnabled
    ? aiModelOptions
    : aiModelOptions.filter((option) => option.modelKey !== "deepseek-v4.1-flash-fast");
  const haikuDefaultEnabled = true;
  const haiku55Enabled = true;
  const gatedModelOptions = grokGemini4Enabled
    ? flagModelOptions
    : flagModelOptions.filter((option) => !isGrokGemini4ModelKey(option.modelKey));
  const ticketModelOptions = htpr8207ModelsEnabled
    ? gatedModelOptions
    : gatedModelOptions.filter((option) => !isHtpr8207ModelKey(option.modelKey));
  const visibleModelOptions = haikuDefaultEnabled || haiku55Enabled
    ? ticketModelOptions.filter((option) => isAiModelOptionVisible(option, true, true, true))
    : ticketModelOptions.filter((option) => isAiModelOptionVisible(option, false, true, true));
  return <AIModelDropDownList {...props} haikuDefaultEnabled={haikuDefaultEnabled} haiku55Enabled={haiku55Enabled} visibleModelOptions={visibleModelOptions} />;
};

function useTaskWriterBoardContext(destinationProject: IProject | null | undefined) {
  const openProject = useRecoilValue(currentProjectAtom);
  const openBilling = useCurrentBoardBilling();
  return resolveTaskWriterBoardContext({ destinationProject: destinationProject ?? undefined, openProject, openBilling });
}

function useTaskWriterPicker(destinationProject: IProject | null | undefined) {
  const pickerAuto = useFlag(HTPR_8995_PICKER_AUTO_FLAG);
  const { teamId, billing, boardDefaultId } = useTaskWriterBoardContext(destinationProject);
  const preference = useAiModelPreference("taskWriter", { teamId, billing, boardDefaultId });
  const { data: userPreferences } = useGetUserPreferences();
  const [override, setOverride] = useState<{ teamId: typeof teamId; auto: boolean } | null>(null);
  const stored = getAiModelPreferenceIds(userPreferences.aiModelPreferences, "taskWriter", teamId);
  const storedPick = stored.teamScoped ?? stored.global;
  const autoOverride = override?.teamId === teamId ? override.auto : null;
  const autoSettled = preference.teamModelPending ? false : taskWriterShowsAuto(storedPick, preference.usesPlanDefault);
  const showAuto = pickerAuto && (autoOverride ?? autoSettled);
  const currentAiOption = showAuto ? toAutoModelOption(preference.currentAiOption) : preference.currentAiOption;
  const currentOptions = pickerAuto
    ? withTaskWriterAutoOption(aiOptions, preference.currentAiOption)
    : aiOptions;
  const setAiOption = (option: TAiModal) => {
    if (pickerAuto) setOverride({ teamId, auto: option.id === AUTO_MODEL_OPTION_ID });
    preference.setAiOption(option);
  };
  const namedPick = Boolean(storedPick && getAiModelOptionById(storedPick));
  const deferModel = taskWriterDefersModel(pickerAuto, preference.teamModelPending, autoOverride, namedPick);
  return { teamId, billing, currentAiOption, setAiOption, currentOptions, deferModel };
}

export function useTaskWriterModel(destinationProject: IProject | null | undefined) {
  const { currentAiOption, deferModel } = useTaskWriterPicker(destinationProject);
  if (deferModel) return undefined;
  return currentAiOption
    ? { id: currentAiOption.id, source: currentAiOption.source }
    : undefined;
}

export const TaskWriterModelPicker = ({
  project,
  mobile,
  className,
}: {
  project?: IProject | null;
  mobile?: boolean;
  className?: ClassNameValue;
}) => {
  const { teamId, billing, currentAiOption, setAiOption, currentOptions } = useTaskWriterPicker(project);
  return (
    <AIModelDropDownButton
      optionCallback={setAiOption}
      aiSelected={currentAiOption}
      currentOptions={currentOptions}
      modelTeamId={teamId}
      modelBilling={billing}
      stackSubmenus
      mobileQuickPicker={mobile}
      className={className}
    />
  );
};

export default AIModelDropDownButton;
