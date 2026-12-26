
import { IAnnouncement } from "@/models/Announcements/model";
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/lib/httpClient";
import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";
import { useHydrated } from "@/hooks/General/useHydrated";

export const prefixUseGetAnnouncements = 'In-App Announcements'

export const useGetAnnouncements = (
    userId:number|undefined,
    initialData?:any,
    options?: { enabled?: boolean },
) => {
    return useQuery({
        queryKey:[prefixUseGetAnnouncements, userId], 
        queryFn:() => getUserAnnouncements(userId),
        enabled: options?.enabled ?? true,
        ...(useHydrated()
          ? {}
          : { queryKey: [prefixUseGetAnnouncements, userId, "hydrating"], enabled: false }),
        
        initialData:initialData??[],
        initialDataUpdatedAt: 0,
        staleTime: 5 * 60_000,
        refetchOnWindowFocus:false,

})
}



const getUserAnnouncements = async(userId:number|undefined):Promise<IAnnouncement[]|null|undefined>=>{
    if (!userId) return null
    try {
        const bootstrapped = await consumeEarlyAppShellBootstrapSlice<IAnnouncement[]>(
            "announcements",
            userId,
        )
        if (Array.isArray(bootstrapped)) return bootstrapped
        const response = await getJson(`/api/users/announcements/getUserAnnouncements?userId=${userId}`)
        return response
    } catch (error) {
        console.log("🚀 ~ getUserAnnouncements ~ error:", error)
        return undefined
    }
}
