import {
  AUTO_MODEL_OPTION_ID,
  getAiModelOptionById,
  toAutoModelOption,
  type TAiModelOption,
} from "@/lib/aiModelOptions";
import type { TAiModelPreferenceSurface } from "@/lib/aiModelPreferences";

export function autoDefaultForSurface(surface: TAiModelPreferenceSurface): boolean {
  return surface === "taskWriter" || surface === "aiChat";
}

export function preferredPickerOption(
  resolved: TAiModelOption,
  autoDefault: boolean,
): TAiModelOption {
  return autoDefault ? toAutoModelOption(resolved) : resolved;
}

export function taskWriterShowsAuto(
  storedPick: string | null | undefined,
  usesPlanDefault: boolean,
): boolean {
  if (storedPick === AUTO_MODEL_OPTION_ID) return true;
  return usesPlanDefault && !getAiModelOptionById(storedPick);
}

export function withTaskWriterAutoOption<T extends { id: string }>(
  options: readonly T[],
  base: TAiModelOption,
): T[] {
  const auto = toAutoModelOption(base);
  return [auto as unknown as T, ...options.filter((option) => option.id !== AUTO_MODEL_OPTION_ID)];
}

export function taskWriterPickerOption(
  modelOptionId: string | null | undefined,
  modelSelected: string | null | undefined,
  haiku55Enabled = false,
): TAiModelOption | "auto" | null {
  const id = modelOptionId?.trim() || modelSelected?.trim() || "";
  if (!id) return null;
  if (id === AUTO_MODEL_OPTION_ID) return "auto";
  return getAiModelOptionById(id, haiku55Enabled) ?? null;
}

export function taskWriterDefersModel(
  teamModelPending: boolean,
  pickedAuto: boolean | null,
  namedPick: boolean,
): boolean {
  return teamModelPending && pickedAuto == null && !namedPick;
}

export function autoModelPreferenceAllowed(surface: string, optionId: string): boolean {
  return optionId === AUTO_MODEL_OPTION_ID && (surface === "aiChat" || surface === "taskWriter");
}
