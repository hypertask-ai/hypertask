"use client";

import type { MouseEvent } from "react";
import { CommandMode } from "@/models/enums";
import { useRecoilState } from "@/lib/state";
import { activeItemAtom, inViewObjectAtom, showCommandsAtom } from "@/store";
import CommandDoorButton from "./CommandDoorButton";

export type CommandDoorTask = {
  id: number;
  projectId?: number | null;
  sectionId?: number | null;
  ticketNumber?: string | null;
  section?: string | null;
  title?: string | null;
};

export function useOpenTaskCommands(task?: CommandDoorTask | null) {
  const [, setActiveItem] = useRecoilState(activeItemAtom);
  const [, setInViewObject] = useRecoilState(inViewObjectAtom);
  const [, setShowCommands] = useRecoilState(showCommandsAtom);
  return (commentIndex?: number) => {
    if (task) {
      setActiveItem(task.id);
      setInViewObject({
        taskId: task.id,
        taskProjectId: task.projectId ?? null,
        sectionId: task.sectionId ?? null,
        sectionTitle: task.section ?? null,
        taskTitle: task.title ?? null,
        taskTicketNumber: task.ticketNumber ?? null,
      });
    }
    setShowCommands({
      show: true,
      mode: CommandMode.Command,
      ...(commentIndex === undefined ? {} : { commentIndex }),
    });
  };
}

export function useOpenCommandMenu() {
  const [, setShowCommands] = useRecoilState(showCommandsAtom);
  return () => setShowCommands({ show: true, mode: CommandMode.Command });
}

export const RowCommandDoor = ({
  onClick,
  className = "text-icon-dark-gray hover:text-white-black",
  tooltipLeft = -150,
  tooltipBottom = -40,
}: {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  className?: string;
  tooltipLeft?: number;
  tooltipBottom?: number;
}) => (
  <CommandDoorButton
    variant="item"
    ariaLabel="Row commands"
    hiddenUntilHover
    className={className}
    tooltipLeft={tooltipLeft}
    tooltipBottom={tooltipBottom}
    onClick={onClick}
  />
);
