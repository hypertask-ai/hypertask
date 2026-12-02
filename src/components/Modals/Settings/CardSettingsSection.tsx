"use client";

import { useCardParts, useSetCardPart } from "@/hooks/General/useCardParts";
import { CARD_PARTS, DEFAULT_CARD_PARTS } from "@/lib/kanban/cardParts";
import SettingsCard from "./SettingsCard";
import SettingsSectionShell from "./SettingsSectionShell";
import SettingsToggle from "./SettingsToggle";

const CardSettingsSection = () => {
  const parts = useCardParts() ?? DEFAULT_CARD_PARTS;
  const setPart = useSetCardPart(parts);
  return (
    <SettingsSectionShell title="Card settings" description="Only affects you. Every board.">
      <SettingsCard>
        {CARD_PARTS.map((part) => (
          <SettingsToggle
            key={part.key}
            square
            label={part.label}
            description={"description" in part ? part.description : undefined}
            inputId={`card-part-${part.key}`}
            value={parts[part.key]}
            checked={parts[part.key]}
            onChange={() => void setPart(part.key, !parts[part.key])}
          />
        ))}
      </SettingsCard>
    </SettingsSectionShell>
  );
};

export default CardSettingsSection;
