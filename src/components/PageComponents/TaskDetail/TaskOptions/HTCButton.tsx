import React from "react";
import CommandDoorButton from "@/components/Common/CommandDoorButton";
import { useRecoilState } from "@/lib/state";
import { showCommandsAtom } from "@/store";
import { CommandMode } from "@/models/enums";

const HTCButton = ({
  isKanban = false,
  htcButtonCallback,
  openCommands,
}: {
  isKanban?: boolean;
  htcButtonCallback?: () => void;
  openCommands?: () => void;
}) => {
  const [_, setShowCommands] = useRecoilState(showCommandsAtom);

  return (
    <CommandDoorButton
      variant={isKanban ? "item" : "bar"}
      ariaLabel={isKanban ? "Card commands" : "Task commands"}
      className={isKanban ? "text-text-light-gray hover:text-white-black" : "-m-1.5 text-text-light-gray hover:text-white-black"}
      tooltipLeft={isKanban ? -225 : -235}
      tooltipBottom={isKanban ? 30 : -45}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (openCommands) return openCommands();
        if (htcButtonCallback) htcButtonCallback();
        setShowCommands({ show: true, mode: CommandMode.Command });
      }}
    />
  );
};

export default HTCButton;
