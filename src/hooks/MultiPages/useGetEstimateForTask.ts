
import { useTaskDetailMetaField } from "@/lib/useTaskDetailMetaField";
import type { TaskId } from "@/lib/ids";
import globalAPIHandlers from "@/utils/api/global";



export const useGetEstimateForTask = (queryKey:any, taskId:number|null, initialData?:any) => {
    return useTaskDetailMetaField("estimate", queryKey, taskId as TaskId | null, () => globalAPIHandlers.getEstimateForTask(taskId), initialData);
}
