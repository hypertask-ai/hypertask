
import { useTaskDetailMetaField } from "@/lib/useTaskDetailMetaField";
import type { TaskId } from "@/lib/ids";
import globalAPIHandlers from "@/utils/api/global";



export const useGetPriorityForTask = (queryKey:any, taskId:number|null, initialData?:any) => {
    return useTaskDetailMetaField("priority", queryKey, taskId as TaskId | null, () => globalAPIHandlers.getPriorityForTask(taskId), initialData);
}
