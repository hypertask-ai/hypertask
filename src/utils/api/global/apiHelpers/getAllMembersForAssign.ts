import { ISection } from "@/models/model";
import { getJson } from "@/lib/httpClient"

export const getMembersOwnersForAssignees = async (projectId:number) => {
        try {
            const getMembersOwners = await getJson(`/api/members/getAllForAssignees?projectId=${projectId}`)
            return getMembersOwners;
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }
  
}




