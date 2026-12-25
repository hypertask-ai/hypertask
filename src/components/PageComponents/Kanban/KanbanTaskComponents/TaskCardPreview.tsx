import React from "react";
import type { DraggableProvided, DraggableStateSnapshot } from "@hello-pangea/dnd";

import { splitAssignees } from "@/lib/assignees";
import type { IProject, ITask } from "@/models/model";
import type { TBoardSubtaskSetting } from "@/models/Views/model";
import { useBoardCardData } from "./BoardCardData";
import type { BlockerUser } from "./BlockerChip";
import KanbanTaskCard from "./KanbanTaskCard";

type TaskCardPreviewProps = {
  task: ITask;
  project: IProject;
  currentSetting: TBoardSubtaskSetting;
  blockingUser?: BlockerUser;
  provided: DraggableProvided;
  snapshot: DraggableStateSnapshot;
  onReveal: (taskId: number, restoreFocus?: boolean) => void;
  onOpen: (task: ITask) => void;
};

const TaskCardPreview = ({
  task,
  project,
  currentSetting,
  blockingUser,
  provided,
  snapshot,
  onReveal,
  onOpen,
}: TaskCardPreviewProps) => {
  const { humanAssignees, agentAssignees } = splitAssignees(task.assignees);
  const hasDraft = useBoardCardData(task.projectId)?.draftTaskIds.has(task.id) ?? false;
  const reveal = () => onReveal(task.id);
  const open = () => onOpen(task);

  return (
    <KanbanTaskCard
      progressive
      task={task}
      project={project}
      currentSetting={currentSetting}
      assignedUsers={humanAssignees}
      agentAssignees={agentAssignees}
      blockingUser={blockingUser}
      active={false}
      hover={false}
      hasDraft={hasDraft}
      provided={provided}
      snapshot={snapshot}
      onFocusCapture={(event) => {
        if (event.target.matches(":focus-visible")) onReveal(task.id, true);
      }}
      openDetail={open}
      updateActiveItemAndItemInView={reveal}
      setShowAssignModal={reveal}
      setShowEstimateModal={reveal}
      setShowPriorityModal={reveal}
      setShowCreateLabelModal={reveal}
      toggleDueDate={reveal}
      toggleDelete={reveal}
      markTaskAsDone={reveal}
      archiveNotificationCallback={reveal}
      handleStarTask={reveal}
      eHandler={reveal}
      onParentTaskClick={open}
      onSubtaskClick={open}
    />
  );
};

export default React.memo(TaskCardPreview);
