import React, { useContext } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { cn } from "@/utils/undoActions/helperFuncs";

export interface TaskInfoLabelProps {
  children: React.ReactNode;
  className?: string;
  onClick?: () => void;
}

export const TaskInfoLabel: React.FC<TaskInfoLabelProps> = ({
  children,
  className,
  onClick,
}) => {
  const _mbl = useContext(MobileViewContext);
  const layout = cn(
    _mbl ? "w-[88px] shrink-0 text-meta" : "w-[25%] @sm:w-1/2",
    "text-text-light-gray font-medium",
    className
  );

  if (!onClick) {
    return (
      <span data-task-property-label={undefined} className={layout}>
        {children}
      </span>
    );
  }

  return (
    <button
      type="button"
      data-task-property-label={undefined}
      onClick={onClick}
      className={cn(
        layout,
        "cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary"
      )}
    >
      {children}
    </button>
  );
};
