import { postJson } from "@/lib/httpClient"
import { ISection } from "@/models/model"
import type { ProjectId, UserId } from "@/lib/ids";

export const getAllManageColumnsAPI = async (projectId: ProjectId | number|null|undefined, userId: UserId | number) => {
    console.log("🚀 ~ getAllManageColumnsAPI ~ projectId:", projectId)
    if (!projectId) return false
    try {

        const response = await postJson<ISection[]>(`/api/section/getProjectSections`, { userId, projectId})
        return response
    } catch (error) {
        console.log("🚀 ~ getAllManageColumnsAPI ~ error:", error)
        
    }
    
    return undefined;
}




