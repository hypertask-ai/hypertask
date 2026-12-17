import React, { useContext, useEffect, useState } from "react";
import { BulkActionButtons } from "@/components/PageComponents/MyTasks/MyTasksBulkActionBar";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { MOBILE_TARGET } from "@/lib/configs/general.config";

import { useKanbanBulkSelection } from "@/lib/contexts/Kanban/BulkSelectionContext";
import CommandDoorButton from "@/components/Common/CommandDoorButton";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";

const ghostIconButtonClass =
  "rounded-[4px] p-1.5 text-text-light-gray transition-colors hover:bg-hover-active hover:text-white-black disabled:cursor-not-allowed disabled:opacity-40";

const desktopBarClass =
  "fixed bottom-5 left-1/2 z-menu flex -translate-x-1/2 items-center gap-3 rounded-[5px] bg-modalBackground px-3 py-2 text-content text-white-black customshadow-4";
const phoneBarClass =
  "fixed inset-x-2 z-menu flex flex-wrap items-center justify-center gap-2 rounded-[5px] bg-modalBackground px-3 py-2 text-content text-white-black customshadow-4";
const desktopFlaggedBarStyle = { bottom: "var(--quick-tips-clearance, 20px)" };
const phoneBarStyle = { bottom: "calc(var(--mobile-dock-h, 0px) + 16px + env(safe-area-inset-bottom))" };

const KanbanBulkActionBar = () => {
  const isMobile = useContext(MobileViewContext);
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);
  const [showHint, setShowHint] = useState(false);
  const {
    selectedCount,
    failedIds,
    isProcessing,
    openBulkCommand,
    archiveSelected,
    clearSelection,
  } = useKanbanBulkSelection();

  useEffect(() => {
    if (isMobile) return;
    if (selectedCount === 0) {
      setShowHint(false);
      return;
    }
    if (showHint) return;
    try {
      const key = "htpr-8976-mouse-multiselect-hint";
      if (window.localStorage.getItem(key) === "seen") return;
      window.localStorage.setItem(key, "seen");
      setShowHint(true);
    } catch {
      return;
    }
  }, [isMobile, selectedCount, showHint]);

  if (selectedCount === 0) return null;

  const phoneBar = isMobile;
  let barStyle: React.CSSProperties | undefined;
  if (phoneBar) barStyle = phoneBarStyle;
  else barStyle = desktopFlaggedBarStyle;

  return (
    <div
      className={phoneBar ? phoneBarClass : desktopBarClass}
      style={barStyle}
      role="status"
      aria-live="polite"
    >
      <span>
        {selectedCount} selected
        {failedIds.size > 0 ? ` · ${failedIds.size} failed` : ""}
      </span>
      {(showHint) && (
        <span className="text-meta text-text-light-gray">
          Ctrl+click or Shift+click for more
        </span>
      )}
      {(
        <BulkActionButtons
          isProcessing={isProcessing}
          archiveSelected={archiveSelected}
          openBulkCommand={openBulkCommand}
          buttonClassName={`${ghostIconButtonClass} ${isMobile ? MOBILE_TARGET : ""}`}
        />
      )}
      {lightningDoorEnabled ? (
        <CommandDoorButton
          variant="bar"
          label="Commands"
          ariaLabel="Bulk commands"
          disabled={isProcessing}
          className="bg-active-elementBg px-3 text-content text-white-black transition-colors hover:bg-hover-active"
          tooltipLeft={-120}
          tooltipBottom={40}
          onClick={() => openBulkCommand()}
        />
      ) : null}
      {!lightningDoorEnabled && (
      <button
        type="button"
        className="rounded-[4px] bg-white-black px-3 py-1.5 text-content text-white-black-inverted transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
        onClick={() => openBulkCommand()}
        disabled={isProcessing}
      >
        Open actions
      </button>
      )}
      {(
        <button
          type="button"
          className="ml-1 text-meta text-text-light-gray hover:text-white-black"
          onClick={clearSelection}
        >
          Esc
        </button>
      )}
    </div>
  );
};

export default KanbanBulkActionBar;
