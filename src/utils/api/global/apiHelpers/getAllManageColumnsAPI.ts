import { postJson } from "@/lib/httpClient"
import { ISection } from "@/models/model"

export const getAllManageColumnsAPI = async (projectId:number|null|undefined, userId:number) => {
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




