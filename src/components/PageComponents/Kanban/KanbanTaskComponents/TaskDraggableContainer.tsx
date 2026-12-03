import { IProject, ITask } from "@/models/model";
import Link from "next/link";
import React, { useCallback, ReactNode, useContext } from "react";
import { DraggableProvided, DraggableStateSnapshot } from "@hello-pangea/dnd";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7614_SELECTED_CARD_BORDER_FLAG, HTPR_9070_STILL_FOCUS_BAR_FLAG } from "@/lib/flags/keys";
import { HTPR_8927_BOARD_CARD_OVERFLOW_FLAG } from "@/lib/flags/definitions/htpr-8927-board-card-overflow";
import { HTPR_8976_MOUSE_MULTISELECT_FLAG } from "@/lib/flags/definitions/htpr-8976-mouse-multiselect";
interface ITaskDraggableContainer {
  children: ReactNode;
  selectionControl?: ReactNode;
  provided?: DraggableProvided;
  active: boolean;
  selected?: boolean;
  selectionMode?: boolean;
  onSelectToggle?: (event: React.MouseEvent<HTMLElement>) => void;
  blocked?: boolean;
  snapshot?: DraggableStateSnapshot;
  _currentProject?: IProject;
  openDetail: () => void;
  taskHref: string;
  parentClassName?: string;
  linkClassName?: string;
}

const TaskDraggableContainer: React.FC<ITaskDraggableContainer> = ({
  children,
  selectionControl,
  taskHref,
  provided,
  active,
  selected = false,
  selectionMode = false,
  onSelectToggle,
  blocked,
  _currentProject,
  snapshot,
  openDetail,
  parentClassName,
  linkClassName,
}) => {
  const isMbl = useContext(MobileViewContext);
  const selectedCardBorder = useFlag(HTPR_7614_SELECTED_CARD_BORDER_FLAG);
  const cardOverflowClamp = useFlag(HTPR_8927_BOARD_CARD_OVERFLOW_FLAG);
  const mouseMultiselect = useFlag(HTPR_8976_MOUSE_MULTISELECT_FLAG);
  const stillFocusBar = useFlag(HTPR_9070_STILL_FOCUS_BAR_FLAG);
  const selectionLine = selectedCardBorder
    ? "!outline-solid !outline-1 !-outline-offset-1 !outline-hypertasks-purple"
    : "ring-1 ring-inset ring-hypertasks-purple";
  const cardState = selected
    ? blocked
      ? "selected-blocked"
      : "selected"
    : active
      ? blocked
        ? "active-blocked"
        : "active"
      : blocked
        ? "blocked"
        : "plain";
  const selectedKeepsLayout = Boolean(onSelectToggle) && active && !blocked;
  const stroke = {
    "selected-blocked": "border-l-4 border-[hsl(0_62.8%_30.6%)]",
    selected: selectedKeepsLayout ? "border-l-4 border-transparent" : "border-l-0",
    "active-blocked": "border-l-4 border-[hsl(0_62.8%_30.6%)]",
    active: "border-l-4 border-white-black",
    blocked: "border-l-4 border-[hsl(0_62.8%_30.6%)]",
    plain: "border-l-0",
  }[cardState];
  const blockedBar = "before:border-l-4 before:border-[hsl(0_62.8%_30.6%)]";
  const overlayBar = {
    "selected-blocked": blockedBar,
    selected: "",
    "active-blocked": blockedBar,
    active: "before:border-l-2 before:border-selected-item-border",
    blocked: blockedBar,
    plain: "",
  }[cardState];
  const stillStroke = cn(
    "border-l-0",
    cardState === "active" && "border-white-black",
    overlayBar && `before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] ${overlayBar}`,
  );
  const stateClasses = {
    "selected-blocked": `${selectionLine} bg-kanban-active-cardbg hover:bg-hover-active`,
    selected: `${selectionLine} bg-kanban-active-cardbg hover:bg-hover-active`,
    "active-blocked": "bg-kanban-active-cardbg hover:bg-hover-active",
    active: "bg-kanban-active-cardbg hover:bg-hover-active",
    blocked: "bg-cardBackground hover:bg-hoverCardBackground",
    plain: "bg-cardBackground hover:bg-hoverCardBackground",
  }[cardState];
  const stroked =
    cardState === "blocked" ||
    cardState === "active" ||
    cardState === "active-blocked" ||
    cardState === "selected-blocked" ||
    (cardState === "selected" && selectedKeepsLayout);
  const cardBody =
    "kanban-task-card group/kanban-selection relative rounded-[5px] outline-none cursor-pointer";

  const getStyle = useCallback(
    (style: any, snapshot: DraggableStateSnapshot) => {
      if (!snapshot.isDragging && _currentProject?.sorting_mode !== "Manual")
        return {};
      if (!snapshot.isDropAnimating) {
        return style;
      }

      return {
        ...style,
        transitionDuration: `0.24s`,
      };
    },
    [_currentProject?.sorting_mode]
  );

  return (
    <div
      ref={provided?.innerRef}
      className={cn(
        isMbl ? "shadow-sm" : "shadow-md",
        isMbl && snapshot?.isDragging && "shadow-md",
        stillFocusBar ? stillStroke : stroke,
        stateClasses,
        cardBody,
        cardOverflowClamp && "min-w-0 max-w-full",
        parentClassName
      )}
      onClick={(event) =>
        onSelectToggle &&
        (event.shiftKey ||
          selectionMode ||
          (mouseMultiselect && (event.ctrlKey || event.metaKey)))
          ? onSelectToggle(event)
          : openDetail()
      }
      {...provided?.draggableProps}
      {...provided?.dragHandleProps}
      style={getStyle(
        provided?.draggableProps?.style,
        snapshot ??
          ({
            isDragging: false,
            isDropAnimating: false,
          } as DraggableStateSnapshot)
      )}
    >
      {selectionControl}
      <Link
        prefetch={false}
        className={cn(
          `flex items-center gap-1.5 flex-wrap ${stroked && !stillFocusBar ? "p-2" : "py-2 pr-2 pl-3"}`,
        cardOverflowClamp &&
          "min-w-0 w-full max-w-full overflow-x-hidden",
          linkClassName
        )}
        href={taskHref}
        onClick={(event) => {
          const shiftSelects =
            onSelectToggle && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && event.button === 0;
          const modifierSelects =
            mouseMultiselect && onSelectToggle && (event.metaKey || event.ctrlKey) && !event.altKey && event.button === 0;
          if (shiftSelects || modifierSelects) {
            event.preventDefault();
            return;
          }
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
            event.stopPropagation();
            return;
          }
          event.preventDefault();
        }}
      >
        {children}
      </Link>
    </div>
  );
};

export default TaskDraggableContainer;
