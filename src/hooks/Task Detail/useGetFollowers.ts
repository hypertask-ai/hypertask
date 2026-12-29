
import { getAllFollowers } from "@/utils/api/Task Detail";
import { useTaskDetailMetaField } from "@/lib/useTaskDetailMetaField";
import type { TaskId } from "@/lib/ids";



export const useGetAllFollowers = (queryKey:any, taskId:number, initialData?:any) => {
    return useTaskDetailMetaField("followers", queryKey, taskId as TaskId, () => getAllFollowers(taskId), initialData);
}
