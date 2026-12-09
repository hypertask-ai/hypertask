import React, { ReactNode } from "react";
import { cn } from "@/utils/undoActions/helperFuncs";

interface HeaderIconWrapperProps {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  id?: string;
  label?: string;
}

const HeaderIconWrapper: React.FC<HeaderIconWrapperProps> = ({
  id,
  children,
  onClick,
  className,
  label,
}) => {
  return (
    <button
      type="button"
      id={id}
      aria-label={label}
      className={cn(
        "board-header-icon flex text-white-black group-hover:text-header-hover-text gap-1 items-center cursor-pointer relative group border-0 bg-transparent p-0 text-left rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary",
        className
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
};

export default HeaderIconWrapper;
