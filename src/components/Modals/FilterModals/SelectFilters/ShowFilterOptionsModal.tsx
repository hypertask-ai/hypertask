/* eslint-disable react/jsx-key */
import {
  ModalHeaderComp,
  ModalInput,
  ModalListContainer,
  ModalRowElementContainer,
} from "@/components/Common/CommonModalComponents";
import { useEffect, useMemo, FC } from "react";
import {
  IFilter,
  IFilterCommandRowEl,
  IFilterModalProps,
  TFilterMatch,
  supportsMatchMode,
} from "@/models/Filters/model";
import { ModalBody } from "reactstrap";
import useHandleMouseGlobal from "@/hooks/General/useHandleMouse";
import { useRecoilValue } from "@/lib/state";
import { currentProjectAtom, currentUserAtom } from "@/store";
import { notStaleFilterHint } from "@/lib/staleness";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { formatDateDisplay } from "@/utils/helperFunctions/Views/FilterHelperFunctions";
import { useFilterView } from "@/hooks/MultiPages/Filters/useFilterView";

const ShowFilterOptions: React.FC<IFilterModalProps & { extraFilters?: React.ReactNode }> = ({
  handleAction,
  toggleFilterMatchOptions,
  view,
  extraFilters,
}) => {
  const {
    keyword,
    onKeyChange,
    selectedIndex,
    setSelectedIndex,
    filteredCommands,
    activeFilters,
  } = useFilterView(view);
  const currentProject = useRecoilValue(currentProjectAtom);
  const { handleMouseEnter, handleMouseLeave, handleMouseMove, elRef } =
    useHandleMouseGlobal({ setSelectedIndex });

  const onClickOrEnterHandler = (idx: number) => {
    setTimeout(() => handleAction(filteredCommands[idx].commandMode), 20);
  };

  const keyDownHandler = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest?.('input[type="checkbox"], [role="checkbox"]')) return;
    if (e.keyCode === KeyCodes.ENTER && filteredCommands[selectedIndex])
      onClickOrEnterHandler(selectedIndex);

    if (e.keyCode === KeyCodes.ARROW_LEFT) {
      e.preventDefault();
      toggleFilterMatchOptions();
    }

    if (e.keyCode === KeyCodes.ARROW_RIGHT) {
      e.preventDefault();
      toggleFilterMatchOptions();
    }
  };

  useEffect(() => {
    document.addEventListener("keydown", keyDownHandler);
    return () => {
      document.removeEventListener("keydown", keyDownHandler);
    };
  }, [keyword, filteredCommands, selectedIndex, toggleFilterMatchOptions]);

  return (
    <>
      <ModalHeaderComp header="Filters">
        <ToggleFilterType
          selectedOption={activeFilters.matchFilters}
          handleFilterChange={toggleFilterMatchOptions}
        />
      </ModalHeaderComp>
      <ModalBody className="p-0 rounded-b-[4px]">
        <ModalInput
          id="filter-input"
          value={keyword}
          placeholder="Enter to (un)select"
          onChange={onKeyChange}
        />
        <ModalListContainer className="max-h-[364px]"
          handleMouseMove={handleMouseMove}
          id="filteredCommandsList"
        >
          {filteredCommands?.map((filter, index) => {
            return (
              <ModalRowElementContainer
                onMouseEnter={() => handleMouseEnter(index)}
                handleMouseLeave={handleMouseLeave}
                onClick={() => onClickOrEnterHandler(index)}
                id={`filter-htc-option-${index}`}
                index={index}
                commandRef={elRef}
                isSelected={selectedIndex === index}
                className={filter.key === "NotStale" ? "h-auto py-1.5" : undefined}
              >
                <FilterCommandRowEl
                  el={filter}
                  activeFilters={activeFilters}
                  view={view}
                  warnDays={currentProject?.staleWarnDays}
                />
              </ModalRowElementContainer>
            );
          })}
          {extraFilters}
        </ModalListContainer>
      </ModalBody>
    </>
  );
};

export const ToggleFilterType = ({
  selectedOption,
  handleFilterChange,
  noun = "Filters",
}: {
  selectedOption: TFilterMatch;
  handleFilterChange: (filter: TFilterMatch) => void;
  noun?: string;
}) => {
  let label = `Match ${selectedOption === "ALL" ? "ALL" : "ANY"} ${noun}`;
  if (selectedOption === "HIDE") label = `Hide ${noun}`;
  return (
    <div
      className="text-meta cursor-pointer items-center text-white-black text-nowrap"
      onClick={() =>
        handleFilterChange(selectedOption === "ALL" ? "ANY" : "ALL")
      }
    >
      <span>{label}</span>
    </div>
  );
};

const FilterCommandRowEl: React.FC<IFilterCommandRowEl & { view: "Kanban" | "Calendar" | "MyTasks"; warnDays?: number | null }> = ({
  el,
  activeFilters,
  view,
  warnDays,
}) => {
  const currentlyActive = activeFilters.addedFilters.find(
    (filter) => filter.type === el.type
  );

  return (
    <>
      <span className="flex min-w-0 flex-col">
        <span>{el.name}</span>
        {el.key === "NotStale" && (
          <span className="text-micro font-normal text-muted-foreground">
            {notStaleFilterHint(warnDays)}
          </span>
        )}
      </span>

      {currentlyActive && (view === "Kanban" || view === "MyTasks") && (
        <RenderActiveFilters elKey={el.key} currentlyActive={currentlyActive} />
      )}
    </>
  );
};

interface RenderActiveFiltersProps {
  elKey: string;
  currentlyActive: IFilter;
}
const RenderActiveFilters: FC<RenderActiveFiltersProps> = ({
  currentlyActive,
  elKey,
}) => {
  const currentUser = useRecoilValue(currentUserAtom);
  const getPayloadToDisplay = (currentlyActive: IFilter) => {
    let payload: any[];
    switch (currentlyActive.type) {
      case "Assignees":
      case "BlockedByPerson":
      case "UpdatedBy":
      case "CreatedBy":
        if (elKey === "AssigneeToMe") {
          if (
            currentlyActive.searchPayload &&
            currentlyActive.searchPayload.some(
              (x: any) => x.id === currentUser?.id
            )
          ) {
            return "Active";
          }
          return;
        } else {
          payload = currentlyActive.searchPayload.map((x) => x.displayName);
        }
        break;
      case "Labels":
        payload = currentlyActive.searchPayload.map((x) => x.value);
        break;
      case "Size":
        payload = currentlyActive.searchPayload.map((x) => x.estimate_value);
        break;
      case "Priority":
        payload = currentlyActive.searchPayload.map((x) => x.Priority_Value);
        break;
      case "DueDate":
      case "CreatedAt":
      case "UpdatedRange":
        return formatDateDisplay(currentlyActive.searchPayload);
      default:
        return "Active";
    }
    if (payload && payload.length > 3) {
      return `${payload.slice(0, 3).join(", ")} +${payload.length - 3} more`;
    } else if (payload) {
      return payload.join(", ");
    }
    return "Active";
  };

  const displayText = useMemo(
    () => getPayloadToDisplay(currentlyActive),
    [currentlyActive, elKey, currentUser]
  );

  if (!displayText) return null;
  return (
    <span className="text-micro font-medium">
      {displayText}
      {currentlyActive.type === "Labels" && currentlyActive.match === "HIDE" ? (
        <span className="ml-1 text-text-light-gray">· Hide</span>
      ) : null}
      {supportsMatchMode(currentlyActive.type) && currentlyActive.match === "ALL" && (
        <span className="ml-1 text-text-light-gray">· ALL</span>
      )}
    </span>
  );
};

export default ShowFilterOptions;
