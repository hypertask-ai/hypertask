import SearchTasks from "@/components/Modals/commands/searchTasks";
import {
  TaskRelationType,
  useTaskRelations,
} from "@/hooks/Task Detail/useTaskRelations";
import { ITask, TaskRelations } from "@/models/model";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";

type Props = {
  closeHandler: () => void;
  currentTaskId: number;
  header: string;
  onRelationAdded?: (relations: TaskRelations[]) => void | Promise<void>;
  relationType: TaskRelationType;
};

const TaskRelationPicker = ({
  closeHandler,
  currentTaskId,
  header,
  onRelationAdded,
  relationType,
}: Props) => {
  const { addRelations } = useTaskRelations();

  const addRelation = async (task: ITask) => {
    try {
      const response = await addRelations(
        {
          currentTaskId,
          relatedTasks: [
            {
              projectId: task.projectId,
              uniqueIndex: task.uniqueIndex,
            },
          ],
        },
        relationType
      );
      const addedRelations = Array.isArray(response?.data)
        ? response.data
        : [];
      if (addedRelations.length === 0) {
        notifyError(new Error("Task relation already exists or cannot be added"), { action: "add-task-relation", fallback: "Task relation already exists or cannot be added", bucket: "user" });
        return;
      }
      await onRelationAdded?.(addedRelations);
      toast.success("Task relation added");
      closeHandler();
    } catch (error: any) {
      notifyError(error, { action: "add-task-relation", fallback: "Unable to add task relation" });
    }
  };

  return (
    <SearchTasks
      closeHandler={closeHandler}
      currentTaskId={currentTaskId}
      header={header}
      onSelect={addRelation}
    />
  );
};

export default TaskRelationPicker;
