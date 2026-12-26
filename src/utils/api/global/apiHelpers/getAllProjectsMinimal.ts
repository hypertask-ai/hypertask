import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";
import { getJson } from "@/lib/httpClient"
import type { TeamId } from "@/lib/ids";

export const getAllProjectsMinimal = async (mode?:"ExtraMinimal") => {
        try {
            if (mode === "ExtraMinimal") {
                const bootstrapped = await consumeEarlyAppShellBootstrapSlice<unknown[]>("projects");
                if (Array.isArray(bootstrapped)) return bootstrapped;
            }
            const AllProjectsMinimal = await getJson(`/api/projects/getAllMinimal?mode=${mode}`)
            return AllProjectsMinimal;
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }
  
}


export const getAllTeamMembers = async (teamId: TeamId | string) => {
    try {
        const allTeamMembers = await getJson(`/api/members/getAllTeamMembers?teamId=${teamId}`)
        return allTeamMembers;
    } catch (error) {
        console.error("Error getting Assignees and Members:", error);
        throw error;
    }

}







