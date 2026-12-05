import { ISection } from "@/models/model";
import { postJson } from "@/lib/httpClient";

export const getSectionsForMoveTask = async (projectId:number) => {
    try {
        const response = await postJson<ISection[]>(`/api/section/getProjectSections`, {
            projectId:projectId
          });
          let responseArray:ISection[] = response;
          return responseArray;
        } catch (error) {
        console.error("Error getting Assignees and Members:", error);
        throw error;
    }

}