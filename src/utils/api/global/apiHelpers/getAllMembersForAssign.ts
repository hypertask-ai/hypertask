import { ISection } from "@/models/model";
import { getJson } from "@/lib/httpClient"
import type { ProjectId } from "@/lib/ids";

export const getMembersOwnersForAssignees = async (projectId: ProjectId | number) => {
        try {
            const getMembersOwners = await getJson(`/api/members/getAllForAssignees?projectId=${projectId}`)
            return getMembersOwners;
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }
  
}




