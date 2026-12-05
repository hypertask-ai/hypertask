import { getJson } from "@/lib/httpClient"

export const getAllReminders = async (userId:number|null):Promise<any | undefined> => {
    if (!userId) return
        try {
            const getMembersOwners = await getJson(`/api/reminders/getAll?userId=${userId}`)
            return getMembersOwners ;
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }
  
}




