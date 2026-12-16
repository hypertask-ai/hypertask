import React, { useContext } from "react";
import Image from "next/image";
import Tooltip from "@/components/Common/Tooltip";
import CommandDoorButton from "@/components/Common/CommandDoorButton";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { useRecoilState } from "@/lib/state";
import { showCommandsAtom } from "@/store";
import { CommandMode } from "@/models/enums";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import useDarkMode from "@/hooks/MultiPages/HTC/useDarkMode";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";

const HTCButton = ({
  isKanban = false,
  htcButtonCallback,
}: {
  isKanban?: boolean;
  htcButtonCallback?: () => void;
}) => {
  const headerIconSizeEnabled = !isKanban;
  const [_, setShowCommands] = useRecoilState(showCommandsAtom);
  const isMobile = useContext(MobileViewContext);
  const { effectiveTheme } = useDarkMode();
  const isApple = useDeviceContext();
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);

  return (
    <>
      {lightningDoorEnabled ? (
        <CommandDoorButton
          variant={isKanban ? "item" : "bar"}
          className={isKanban ? "text-[#696b6e] hover:text-[#95999E]" : "text-text-light-gray hover:text-white-black"}
          tooltipLeft={isKanban ? -225 : -235}
          tooltipBottom={isKanban ? 30 : -45}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (htcButtonCallback) htcButtonCallback();
            setShowCommands({ show: true, mode: CommandMode.Command });
          }}
        />
      ) : isMobile ? (
        <div
          className="relative h-8 w-8 flex items-center justify-center bg-back-button rounded-full [.ht-square-corners_&]:rounded-[4px] group"
          onClick={() =>
            setShowCommands({ show: true, mode: CommandMode.Command })
          }
        >
          <Image src={"/HTCLogoGrayMbl.png"} width={18} height={14} alt="" />
        </div>
      ) : (
        <div
          className={`relative group ${
            isKanban ? "w-[14px]" : headerIconSizeEnabled ? "w-5" : "w-[16px]"
          }  rounded-full [.ht-square-corners_&]:rounded-[4px] cursor-pointer flex items-center justify-center`}
          onClick={(e: any) => {
            e.preventDefault();
            e.stopPropagation();
            if (htcButtonCallback) htcButtonCallback();
            setShowCommands({ show: true, mode: CommandMode.Command });
          }}
        >
          <Image
            src={
              isKanban && effectiveTheme === "dark"
                ? "/loginLogoMain.png"
                : "/HTCLogoGray.png"
            }
            width={headerIconSizeEnabled ? 20 : 16}
            height={headerIconSizeEnabled ? 20 : 16}
            className={headerIconSizeEnabled ? "h-5 w-5 object-contain" : undefined}
            alt=""
          />
          <Tooltip
            left={-235}
            bottom={-45}
            text="Hypertask Command"
            keyCombination={[`${!isApple ? "CTRL" : "CMD"}`, "K"]}
          />
        </div>
      )}
    </>
  );
};

export default HTCButton;
