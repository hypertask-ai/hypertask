import { getJson } from "@/lib/httpClient"
import { IPriority } from "@/models/model";
import { getTaskDetailMeta, hasSessionCookie } from "./getTaskDetailMeta";

export const getPriorityForTask = async (taskId:number|null):Promise<IPriority | undefined> => {
    if (!taskId) return
        try {
            if (!hasSessionCookie()) {
                const legacy = await getJson<IPriority>(`/api/priority/getByTask?taskId=${taskId}`)
                return legacy;
            }
            const meta = await getTaskDetailMeta(taskId)
            return meta.priority as IPriority;
        } catch (error) {
            console.error("Error getting task priority:", error);
            throw error;
        }
}
