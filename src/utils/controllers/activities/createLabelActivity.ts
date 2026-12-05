import type { ITaskLabelActivity, ITaskLabelActivityActor, TTaskStatus } from "@/models/ActivityModels";
import createActivity from "./createActivity";
import type { Prisma } from "@prisma/client";

interface IProps {
  userObj: ITaskLabelActivityActor;
  toTaskLabel: {
    id: number;
    taskId: number;
    labelId: string;
    label?: { id: string; value: string | null } | null;
  };
  taskId: number;
  status: TTaskStatus;
  transaction?: Prisma.TransactionClient;
  fromAgent?: {
    id: string;
    userId: number;
    displayName: string;
    photoURL?: string | null;
  } | null;
}

const createLabelActivity = async ({
  userObj,
  taskId,
  toTaskLabel,
  status,
  fromAgent,
  transaction,
}: IProps) => {
  const activityBody: ITaskLabelActivity = {
    type: "TaskLabel",
    status,
    data: {
      fromUserId: userObj.id,
      fromUserDisplayName: userObj.displayName ?? "",
      fromUser: userObj,
      fromAgent,
      toLabel: {
        id: toTaskLabel.id,
        taskId: toTaskLabel.taskId,
        labelId: toTaskLabel.labelId,
        ...(toTaskLabel.label
          ? { label: { id: toTaskLabel.label.id, value: toTaskLabel.label.value ?? "" } }
          : {}),
      },
    },
  };

  return createActivity({
    activityBody,
    taskId,
    transaction,
  });
};

export default createLabelActivity;
