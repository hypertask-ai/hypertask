import { useFlag } from "@/hooks/useFlag";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";
import TaskInfo from "../TaskInfoColumn/TaskInfo";
import type { ITaskInfoContainer } from "../TaskInfoColumn/taskInfoHelpers";
import SubTaskLink from "../TopRow/SubtaskLink";
import type { ProjectId } from "@/lib/ids";
import PhoneTicketFields from "./PhoneTicketFields";

export default function PhoneTicketInfo(props: ITaskInfoContainer) {
  const phoneTicketPageOn = useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG);
  const { embedded } = useTaskContext();
  const { currentTask, priority_, toggleMoveModal, toggleMoveToBoardModal, togglePriorityModal } = props;
  if (!phoneTicketPageOn || embedded) return <TaskInfo {...props} />;
  return (
    <PhoneTicketFields
      task={currentTask}
      priorityIndex={priority_?.priority_index}
      onStatus={toggleMoveModal}
      onBoard={() => toggleMoveToBoardModal()}
      onPriority={() => togglePriorityModal()}
    >
      <SubTaskLink parentTask={currentTask.parentTask} projectId={currentTask.projectId as ProjectId} />
      <TaskInfo {...props} />
    </PhoneTicketFields>
  );
}
