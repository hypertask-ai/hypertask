import { MobileViewContext } from '@/lib/contexts/mobileContext';
import { useFlag } from '@/hooks/useFlag';
import { HTPR_10923_THUMB_BUTTONS_FLAG } from '@/lib/flags/definitions/htpr-10923-thumb-buttons';
import React, { ReactNode, useContext, useRef } from 'react'
export const BELOW_PHONE_BAR_HEIGHT = "min-h-[calc(100svh-var(--mobile-top-bar-h))]";

interface IPageContainer {
  children?: ReactNode;
  bodyClassName?: string;
  belowPhoneBar?: boolean;

}
const TaskDetailMainContainer: React.FC<IPageContainer> = ({ children, bodyClassName = "", belowPhoneBar = false }) => {
  const phoneHeight = belowPhoneBar ? BELOW_PHONE_BAR_HEIGHT : "min-h-screen";
  const scrollContainer = useRef<HTMLDivElement | null>(null);
  const _mbl = useContext(MobileViewContext);
  const biggerText = useFlag(HTPR_10923_THUMB_BUTTONS_FLAG) && belowPhoneBar;
  return (
    <div
      ref={scrollContainer}
      data-phone-ticket-text={biggerText ? "" : undefined}
      className={`
        ${_mbl  
          ? `@container bg-taskDetailPage flex flex-col w-full ${phoneHeight} items-center`
          : "@container flex min-w-0 w-full items-center justify-center flex-col min-h-screen bg-taskDetailPage"
        }`}
    >

      <div
        id="body"
        className={`
        ${bodyClassName}
        ${_mbl
            ? `bg-taskDetal-container flex flex-col no-scrollbar scrollbar-none w-full ${phoneHeight}`
            : "w-full min-w-0 min-h-screen flex flex-col items-start space-y-4 bg-taskDetal-container max-w-[71rem] mx-auto"
          }`}
      >
        {children}
      </div>
    </div>


  )
}

export default TaskDetailMainContainer
