import { getJson } from "@/lib/httpClient"
import { getTaskDetailMeta, hasSessionCookie } from "./getTaskDetailMeta";

export const getAllTaskLabels = async (taskId:number|null):Promise<any | undefined> => {
    if (!taskId) return
        try {
            if (!hasSessionCookie()) {
                const legacy = await getJson(`/api/labels/getByTask?taskId=${taskId}`)
                return legacy ?? [];
            }
            const meta = await getTaskDetailMeta(taskId)
            return meta.labels ?? [];
        } catch (error) {
            console.error("Error getting task labels:", error);
            throw error;
        }
}
