import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import MarkTaskAsDone from "./MarkTaskAsDone";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useContext, useMemo } from "react";
import ArchiveTaskNotification from "./ArchiveTaskNotifications";
import RemindMeTaskDetail from "./RemindMeTaskDetail";
import useArchiveAndNavigate from "@/hooks/Task Detail/useArchiveAndNavigate";
import ShareTaskButton from "./ShareTaskButton";
import HTCButton from "./HTCButton";
import { getTaskDetailHeaderActions } from "@/lib/taskDetailArchiveActions";
import TaskMovement from "../TaskMovement";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";

const TaskOptions = ({ showNavigation = false }: { showNavigation?: boolean } = {}) => {
  const { currentTask, currentItemInTasksPlaylist } = useTaskContext();
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);
  const { markAsDone, navigateToNextTask, navigateToPreviousTask } = useArchiveAndNavigate();
  const hasNotifications = !!(
    currentTask?._count?.notifications && currentTask?._count?.notifications > 0
  );
  const _mbl = useContext(MobileViewContext);
  const headerActions = getTaskDetailHeaderActions({
    hasNotifications,
    isMobile: _mbl,
  });

  if (_mbl) {
    return (
      <div className="flex gap-2" data-task-detail-primary-actions="true">
        <ShareTaskButton />
        {headerActions.includes("archive") && (
          <MarkTaskAsDone markAsDone={markAsDone} />
        )}
        {lightningDoorEnabled ? <HTCButton /> : null}
      </div>
    );
  }

  else
    return (
      <div
        className="flex items-center gap-[16px] mt-[9.75px] self-start"
        data-task-detail-primary-actions="true"
      >
        {showNavigation && (
          <TaskMovement
            currentItemInTasksPlaylist={currentItemInTasksPlaylist}
            navigateToNextTask={navigateToNextTask}
            navigateToPreviousTask={navigateToPreviousTask}
          />
        )}
        <ShareTaskButton />
        {headerActions.includes("remove-notification") && (
          <ArchiveTaskNotification
            navigateToNextTask={navigateToNextTask}
          />
        )}

        {headerActions.includes("archive") && (
          <MarkTaskAsDone markAsDone={markAsDone} />
        )}

        <RemindMeTaskDetail
          isHeader
          color="#696b6e"
          hoverText="#95999E"
          navigateToNextTask={navigateToNextTask}
          remindTask={hasNotifications}
        />
        <HTCButton />
      </div>
    );
};

export default TaskOptions;
