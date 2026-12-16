"use client";

import type { MouseEvent } from "react";
import { Zap } from "lucide-react";
import Tooltip from "./Tooltip";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";
import { cn } from "@/utils/undoActions/helperFuncs";

export type CommandDoorButtonProps = {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  variant?: "item" | "bar";
  label?: string;
  className?: string;
  disabled?: boolean;
  hiddenUntilHover?: boolean;
  tooltipLeft?: number;
  tooltipBottom?: number;
  ariaLabel?: string;
};

const CommandDoorButton = ({
  onClick,
  variant = "bar",
  label,
  className,
  disabled = false,
  hiddenUntilHover = false,
  tooltipLeft = -150,
  tooltipBottom = -40,
  ariaLabel = "Commands",
}: CommandDoorButtonProps) => {
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);
  const isApple = useDeviceContext();
  const isBar = variant === "bar";

  return lightningDoorEnabled ? (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group relative inline-flex cursor-pointer items-center justify-center rounded-[4px] transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        isBar ? "h-8" : "h-6",
        label ? "gap-1" : isBar ? "w-8" : "w-6",
        hiddenUntilHover && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
        className,
      )}
    >
      <span className={cn("flex shrink-0 items-center justify-center", isBar ? "h-8 w-8" : "h-6 w-6")}>
        <Zap size={isBar ? 18 : 16} strokeWidth={1.75} aria-hidden />
      </span>
      {label ? <span className="text-meta">{label}</span> : null}
      <Tooltip
        left={tooltipLeft}
        bottom={tooltipBottom}
        text="Commands"
        keyCombination={[isApple ? "CMD" : "CTRL", "K"]}
      />
    </button>
  ) : null;
};

export default CommandDoorButton;
