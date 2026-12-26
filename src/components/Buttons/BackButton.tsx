import { useRouter } from "next/navigation";
import { FC } from "react";
import { ArrowLeft } from "lucide-react";
import Tooltip from "../Common/Tooltip";
import GoBackLogo from "@/assets/gobackicon.svg";
import Image from "next/image";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useRecoilValue } from "@/lib/state";
import { appShellRailAtom } from "@/store";
import { APP_SHELL_RAIL_OFFSET } from "@/lib/constants/appShellRail";

const BackArrow = ArrowLeft;
const BackTooltip = Tooltip;
const BackImage = Image;

interface BackButtonProps {
  left?: number | string;
  right?: number;
  top?: number;
  goBackHandler?: any;
  className?: string;
}
const BackButton: FC<BackButtonProps> = ({
  left: leftProp = 40,
  top = 40,
  goBackHandler,
  className,
}) => {
  const appShellRailOn = useRecoilValue(appShellRailAtom);
  const left = appShellRailOn ? APP_SHELL_RAIL_OFFSET : leftProp;

  const router = useRouter();
  return (
    <>
      <button
        type="button"
        aria-label="Back"
        className={cn(
          "hidden md:flex fixed z-menu group items-center justify-center cursor-pointer w-10 h-10 rounded-full [.ht-square-corners_&]:rounded-[4px]",
          appShellRailOn
            ? "text-text-light-gray shadow-none hover:text-white-black"
            : "bg-back-button text-white-black",
          className,
        )}
        onClick={() => router.back()}
        style={{
          top,
          left,
        }}
      >
        <BackArrow size={18} strokeWidth={1.75} fill="none" />
        <BackTooltip left={45} bottom={2} text="Back" keyCombination={["ESC"]} />
      </button>
      <button
        type="button"
        aria-label="Back"
        onClick={() => router.back()}
        className={cn(`flex md:hidden fixed z-menu bottom-[110px] right-4 rounded-[20px] [.ht-square-corners_&]:rounded-[4px] justify-center cursor-pointer shadow-customshadow-2 w-fit px-3 py-[2px] h-fit min-h-[44px] gap-2 items-center bg-modalBackground text-text-light-gray`)}
      >
        <BackImage src={GoBackLogo} alt="icon" width={28} height={28} />
        <span>Back</span>
      </button>
    </>
  );
};

export default BackButton;
