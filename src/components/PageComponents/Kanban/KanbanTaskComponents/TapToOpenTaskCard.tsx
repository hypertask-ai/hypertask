"use client";

import { ITask } from "@/models/model";
import { splitAssignees } from "@/lib/assignees";
import KanbanTaskCard from "./KanbanTaskCard";

const TapToOpenTaskCard = ({
  task,
  project,
  hasDraft,
  onOpen,
}: {
  task: ITask;
  project: ITask["project"];
  hasDraft: boolean;
  onOpen: () => void;
}) => {
  const openFromCardControl = () => onOpen();
  const { humanAssignees, agentAssignees } = splitAssignees(task.assignees);

  return (
    <KanbanTaskCard
      task={task}
      project={project}
      currentSetting="None"
      assignedUsers={humanAssignees}
      agentAssignees={agentAssignees}
      blockingUser={task.waitingOnUser ?? undefined}
      active={false}
      hover={false}
      hasDraft={hasDraft}
      openDetail={onOpen}
      updateActiveItemAndItemInView={() => {}}
      setShowAssignModal={openFromCardControl}
      setShowEstimateModal={openFromCardControl}
      setShowPriorityModal={openFromCardControl}
      setShowCreateLabelModal={openFromCardControl}
      toggleDueDate={openFromCardControl}
      toggleDelete={openFromCardControl}
      markTaskAsDone={openFromCardControl}
      archiveNotificationCallback={openFromCardControl}
      handleStarTask={openFromCardControl}
      eHandler={openFromCardControl}
      onParentTaskClick={openFromCardControl}
      onSubtaskClick={openFromCardControl}
    />
  );
};

export default TapToOpenTaskCard;
