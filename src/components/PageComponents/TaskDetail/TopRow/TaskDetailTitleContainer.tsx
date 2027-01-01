import React, { useState, useEffect, useContext } from 'react'
import { useTaskContext } from '@/lib/contexts/TaskDetail/TaskProvider';
import TaskOptions from '../TaskOptions/TaskOptions';
import TaskTitle from './TaskTitle';
import TaskSummary from './TaskSummary';
import { TaskSummaryMobile } from '@/components/Modals/Sheets/SummarySheet';
import SubTaskLink from './SubtaskLink';
import type { ProjectId } from "@/lib/ids";
import BaseTitleContainer from './BaseTitleContainer';
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import MobileTaskDueDate from "./MobileTaskDueDate";
import useCopyURL from "@/hooks/General/useCopyURL";
import Tooltip from "@/components/Common/Tooltip";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10923_THUMB_BUTTONS_FLAG } from "@/lib/flags/definitions/htpr-10923-thumb-buttons";
import { taskDetailClasses } from "@/lib/configs/taskDetail.config";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";

interface TaskDetailTitleContainerProps {
  containerRef?: React.RefObject<HTMLDivElement | null>;
  toggleDueDate: () => void;
  clearDesktopNavigation?: boolean;
}

const TaskDetailTitleContainer = ({ containerRef, toggleDueDate, clearDesktopNavigation = false }: TaskDetailTitleContainerProps) => {
  const { currentTask, parsedTask, cachedLayout, embedded } = useTaskContext();
  const phoneTicketPageOn = useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG);
  const titleBesideBack = useFlag(HTPR_10923_THUMB_BUTTONS_FLAG);
  const _mbl = useContext(MobileViewContext);
  const [isScrolled, setIsScrolled] = useState(false);
  const { copyTicketNumber } = useCopyURL();
  const isApple = useDeviceContext();
  const ticketNumber = currentTask?.ticketNumber?.toUpperCase();

  useEffect(() => {
    const handleScroll = () => {
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      setIsScrolled(scrollTop > 0);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();

    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  const summaryPending = !cachedLayout && !!currentTask && currentTask.Task_Summary === undefined;
  const hasSummary = summaryPending || !!currentTask?.Task_Summary?.[0]?.content;
  const summary = hasSummary && currentTask?.Task_Summary?.[0]?.content && (
    _mbl ? (
      <TaskSummaryMobile markdown={currentTask.Task_Summary[0].content} />
    ) : (
      <TaskSummary taskSummary={currentTask.Task_Summary[0].content} />
    )
  );

  if (phoneTicketPageOn && _mbl && !embedded) {
    return (
      <BaseTitleContainer
        dataAttribute="task-detail"
        containerRef={containerRef}
        scrollsAway
        containerClassName={titleBesideBack ? taskDetailClasses.titleBesideBack : undefined}
        titleRowContent={
          <>
            <TaskTitle />
            <TaskOptions />
          </>
        }
      />
    );
  }

  return (
    <>
      <BaseTitleContainer
        dataAttribute="task-detail"
        containerRef={containerRef}
        clearDesktopNavigation={clearDesktopNavigation}
        showScrollDivider={isScrolled}
        hasSummary={(_mbl && cachedLayout) || hasSummary}
        titleRowContent={
          <>
            <TaskTitle />
            <TaskOptions showNavigation={clearDesktopNavigation} />
          </>
        }
      >
        {cachedLayout && (_mbl || hasSummary) ? (
          <div data-task-summary-slot className={_mbl ? "h-10 w-full shrink-0" : "h-[21px] w-full shrink-0"}>
            {summary}
          </div>
        ) : summaryPending ? <div data-task-summary-slot className={_mbl ? "h-[39px]" : "h-5"} /> : summary}

        <MobileTaskDueDate
          dueDate={currentTask?.dueDate}
          isMobile={_mbl}
          onClick={toggleDueDate}
        />

        {
          !_mbl && <SubTaskLink parentTask={currentTask?.parentTask} projectId={currentTask?.projectId as ProjectId | undefined} />
        }
      </BaseTitleContainer>
      {
          _mbl && <SubTaskLink parentTask={currentTask?.parentTask} projectId={currentTask?.projectId as ProjectId | undefined} className='task-detail-horizontal-padding' />
        }
    </>
  )
}

export default TaskDetailTitleContainer