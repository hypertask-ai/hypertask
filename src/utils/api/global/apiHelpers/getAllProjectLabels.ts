import { getJson } from "@/lib/httpClient"
import { ILabel } from "@/models/model";

export const getAllProjectLabels = async (projectId:number|null|undefined):Promise<ILabel[] | undefined> => {
    if (!projectId) return
        try {
            const getProjectLabels = await getJson<ILabel[]>(`/api/labels/getByProject?projectId=${projectId}`)
            return getProjectLabels
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }
  
}




