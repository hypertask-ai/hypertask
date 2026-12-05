import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { useFlag } from "@/hooks/useFlag";
import Tooltip from "@/components/Common/Tooltip";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { IAgent, IUser } from "@/models/model";
import { useContext } from "react";
import { TaskInfoLabel } from "./TaskInfoLabel";
import { cn } from "@/utils/undoActions/helperFuncs";
import UserAvatar from "@/components/Common/UserAvatar";
import { ParentPersonHovercard } from "@/components/Common/PersonHovercard";
import { Plus } from "lucide-react";

export { TaskInfoColumnContainer } from "./TaskInfoColumnContainer";
export { TaskInfoLabel } from "./TaskInfoLabel";
export { TaskInfoValue } from "./TaskInfoValue";

const MOBILE_CHIP_CLASS =
  "inline-flex min-h-[20px] w-fit max-w-full items-center rounded-sm bg-label-span px-1.5 py-0.5 text-meta font-medium leading-none text-white-black";

export const AssigneeCard = ({ user, i, _mbl, projectId }: { user: IUser | IAgent, i: number, _mbl: boolean, projectId?: number }) => {
  const subject = typeof user.id === "number"
    ? { kind: "user" as const, id: user.id }
    : { kind: "agent" as const, id: user.id };
  return (
    <div
      key={i}
      className={cn(
        _mbl
          ? `${MOBILE_CHIP_CLASS} gap-1.5 overflow-hidden`
          : "flex items-center space-x-2 font-medium overflow-hidden",
        "max-w-full min-w-0"
      )}
    >
      <ParentPersonHovercard projectId={projectId} subject={subject} />
      <UserAvatar
        agentId={subject.kind === "agent" ? subject.id : undefined}
        alt=""
        name={user.displayName}
        photoURL={user.photoURL}
        size={16}
        title={user.displayName}
      />
      <p className={`truncate min-w-0 ${_mbl ? "max-w-[120px] text-meta" : "max-w-full"}`}>{user?.displayName}</p>
    </div>
  )
}

export const TaskInfoRow: React.FC<{ children: React.ReactNode; alignTop?: boolean }> = ({ children, alignTop = false }) => {
  const _mbl = useContext(MobileViewContext);

  return (
    <div className={cn(
      "flex w-full shrink-0 text-[#8E9093]",
      "items-start",
      _mbl ? "min-h-[24px] gap-2 text-meta" : "min-h-[24px]"
    )}>

      {children}
    </div>

  )
}

export const LocalRightSideInfo = (
  {
    title,
    className,
    onClick,
    left,
    bottom,
    tooltipText,
    KeyCombination,
    showTooltip = true,
  }: {
    title: string,
    className?: string,
    onClick?: () => void,
    left: number,
    bottom: number,
    tooltipText: string,
    KeyCombination: any,
    showTooltip?: boolean
  }) => {
  const _mbl = useContext(MobileViewContext);
  const graphite2Enabled = useFlag(HTPR_8054_GRAPHITE_2_FLAG);

  return (
    <>
      <button
        type="button"
        data-task-property-label={graphite2Enabled ? true : undefined}
        onClick={onClick}
        className={cn(
          "cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left border-icon-dark-gray relative group text-text-light-gray font-medium",
          "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary",
          _mbl ? "w-[88px] shrink-0 text-meta" : "w-[25%] @sm:w-1/2 @sm:border-none",
          className
        )}>
        {title}
        {showTooltip && <Tooltip
          portal
          left={left}
          bottom={bottom}
          text={tooltipText}
          keyCombination={KeyCombination}
        />}
      </button>
    </>
  )
}

export const ClickableSpan = (
  {
    title,
    className,
  }: {
    title: string,
    className?: string,
  }
) => {
  const _mbl = useContext(MobileViewContext);
  const normalizedTitle = (title ?? "").trim();
  const isEmptyValue =
    normalizedTitle === "" ||
    normalizedTitle === "-" ||
    normalizedTitle.toLowerCase() === "no priority" ||
    normalizedTitle.toLowerCase() === "no tags" ||
    normalizedTitle.toLowerCase() === "no agents" ||
    normalizedTitle.toLowerCase() === "no due date" ||
    normalizedTitle.toLowerCase() === "no size";

  return (

    <span
      className={cn(
        "text-text-light-gray",
        _mbl
          ? isEmptyValue
            ? "inline-block max-w-full truncate text-meta text-[#8E9093]"
            : `${MOBILE_CHIP_CLASS} truncate`
          : "inline-block max-w-full truncate cursor-pointer",
        className
      )}
    >
      {title}
    </span>
  )
}

export const QuietAddLink = ({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children?: React.ReactNode;
}) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      "appearance-none bg-transparent border-0 p-0 text-left w-fit inline-flex items-center text-meta text-text-light-gray hover:text-white-black group cursor-pointer relative",
      className,
    )}
  >
    <Plus size={8} className="mr-1" strokeWidth={1.75} />
    {label}
    {children}
  </button>
);

export const RightSideInfoTitle = (
  {
    title,
    className,
    onClick,
  }: {
    title: string,
    className: string,
    onClick: () => void
  }) => {
  return (
    <TaskInfoLabel
      onClick={onClick}
      className={className}
    >
      {title}
    </TaskInfoLabel>

  )
}
