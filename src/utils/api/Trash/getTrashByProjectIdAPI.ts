import { ISection } from "@/models/model";
import { postJson } from "@/lib/httpClient"

export const getTrashByProjectIdAPI = async (projectId:number) => {
        try {
            const projectWithTrash = await postJson(`/api/trash/getTrashByProjectId?projectId=${projectId}`)
            return projectWithTrash;
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }
  
}




