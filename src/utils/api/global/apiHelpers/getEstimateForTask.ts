import { getJson } from "@/lib/httpClient"
import { getTaskDetailMeta, hasSessionCookie } from "./getTaskDetailMeta";

export const getEstimateForTask = async (taskId:number|null):Promise<any | undefined> => {
    if (!taskId) return
        try {
            if (!hasSessionCookie()) {
                const legacy = await getJson(`/api/estimate/getByTask?taskId=${taskId}`)
                return legacy;
            }
            const meta = await getTaskDetailMeta(taskId)
            return meta.estimate;
        } catch (error) {
            console.error("Error getting task estimate:", error);
            throw error;
        }
}
