
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/lib/httpClient";


export const fetchSingleTask = async(taskId:number|null)=>{
    if (!taskId) return
    const res = await getJson("/api/tasks/single?id="+taskId);
    return res
}
export const useGetSingleTask = (taskId:number|null, initialData?:any) => {
    return useQuery({
        queryKey:["task-",taskId], 
        queryFn:() => fetchSingleTask(taskId),
        
        initialData:initialData??[]

})
}
