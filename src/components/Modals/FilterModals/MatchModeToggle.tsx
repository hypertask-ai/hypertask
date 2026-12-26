import useFilters from "@/hooks/Homepage/Filters/useFilters";
import { nextFilterMatch, supportsMatchMode, TFilter, TFilterMatch } from "@/models/Filters/model";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { useRecoilValue } from "@/lib/state";
import { currentProjectAtom } from "@/store";
import { getActiveFiltersFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { useEffect, useRef } from "react";
import { HintKey } from "@/components/Common/CommonModalComponents";
import { ToggleFilterType } from "./SelectFilters/ShowFilterOptionsModal";
import { useMyTasksFilterController } from "@/lib/myTasksFilterContext";

type Props = {
  type: TFilter;
  noun: "tags" | "assignees";
  view: "Kanban" | "Calendar" | "MyTasks";
};

const MatchModeToggle = ({ type, noun, view }: Props) => {
  const currentProject = useRecoilValue(currentProjectAtom);
  const { toggleFilterValueMatch } = useFilters();
  const myTasksFilters = useMyTasksFilterController();
  const kanbanActive = getActiveFiltersFromProject(currentProject).addedFilters.find(
    (filter) => filter.type === type
  );
  const myTasksActive = myTasksFilters?.activeFilters.addedFilters.find(
    (filter) => filter.type === type
  );
  const activeFilter = view === "MyTasks" ? myTasksActive : kanbanActive;
  const hideEnabled = type === "Labels";
  const storedMatch = activeFilter?.match;
  let match: TFilterMatch = "ANY";
  if (storedMatch === "HIDE" && hideEnabled) match = "HIDE";
  else if (storedMatch === "ALL") match = "ALL";
  const canToggle =
    (view === "Kanban" || view === "MyTasks") &&
    supportsMatchMode(type) &&
    !!activeFilter?.searchPayload?.length;

  const pending = useRef<TFilterMatch>(match);
  const lastSeen = useRef<TFilterMatch>(match);
  if (lastSeen.current !== match) {
    lastSeen.current = match;
    pending.current = match;
  }
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const flip = () => {
    const next = nextFilterMatch(pending.current, hideEnabled);
    pending.current = next;
    writeQueue.current = writeQueue.current
      .catch((error: unknown) => {
        console.warn("[filters] previous match mode write failed", error instanceof Error ? error.message : String(error));
      })
      .then(() => {
        if (view === "MyTasks") {
          myTasksFilters?.toggleFilterValueMatch(type, next);
          return;
        }
        return toggleFilterValueMatch(type, next);
      });
  };

  useEffect(() => {
    if (!canToggle) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.keyCode !== KeyCodes.ARROW_LEFT &&
        event.keyCode !== KeyCodes.ARROW_RIGHT
      ) {
        return;
      }
      const input = event.target as HTMLInputElement | null;
      if (input?.tagName === "INPUT" && input.value) return;
      event.preventDefault();
      flip();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  });

  if (!supportsMatchMode(type)) return null;

  return (
    <div className="flex flex-col items-end gap-1 whitespace-nowrap">
      {canToggle && (
        <ToggleFilterType selectedOption={match} handleFilterChange={flip} noun={noun} />
      )}
      <span className="text-micro text-text-light-gray">
        <HintKey>SHIFT+ESC</HintKey>to go back
      </span>
    </div>
  );
};

export default MatchModeToggle;
