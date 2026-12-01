import SettingsToggle from "@/components/Modals/Settings/SettingsToggle";
import { cn } from "@/utils/undoActions/helperFuncs";

type EffortChoice<T extends string> = {
  efforts: readonly T[];
  selected?: T;
  label: (effort: T) => string;
  onSelect: (effort: T) => void;
};

function EffortChips<T extends string>({
  choice,
  kind,
}: {
  choice: EffortChoice<T>;
  kind: "effort" | "thinking";
}) {
  return (
    <>
      {choice.efforts.map((effort) => (
        <button
          key={effort}
          type="button"
          data-calm-effort={kind === "effort" ? effort : undefined}
          data-calm-thinking-effort={kind === "thinking" ? effort : undefined}
          aria-pressed={effort === choice.selected}
          className={cn(
            "rounded-[4px] px-2 py-1",
            effort === choice.selected ? "bg-hoverCardBackground text-white-black" : "text-text-light-gray",
          )}
          onClick={() => choice.onSelect(effort)}
        >
          {choice.label(effort)}
        </button>
      ))}
    </>
  );
}

export function CalmModelFooter<T extends string, E extends string>({
  thinking,
  effort,
}: {
  thinking?: EffortChoice<T> & { enabled: boolean; onToggle: () => void };
  effort?: EffortChoice<E>;
}) {
  if (thinking) {
    return (
      <div className="mt-1 border-t border-border-light-gray-thin px-1.5 pt-1.5">
        <SettingsToggle
          square
          inputId="ai-model-thinking-toggle"
          label="Thinking"
          checked={thinking.enabled}
          onChange={thinking.onToggle}
        />
        {thinking.enabled ? (
          <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1">
            <EffortChips choice={thinking} kind="thinking" />
          </div>
        ) : null}
      </div>
    );
  }
  if (!effort) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 border-t border-border-light-gray-thin px-1.5 pt-1.5">
      <span className="px-1 text-text-light-gray">Effort</span>
      <EffortChips choice={effort} kind="effort" />
    </div>
  );
}
