
import globalAPIHandlers from "@/utils/api/global";
import { useTaskDetailMetaField } from "@/lib/useTaskDetailMetaField";
import type { TaskId } from "@/lib/ids";



export const useGetAllTaskLabels = (taskId:number, initialData?:any) => {
    return useTaskDetailMetaField("labels", ["taskLabels",taskId], taskId as TaskId, () => globalAPIHandlers.getAllTaskLabels(taskId), initialData);
}
