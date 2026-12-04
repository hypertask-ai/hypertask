import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";
import { getJson } from "@/lib/httpClient";
import { selectFavorites } from "@/utils/api/global/apiHelpers/favoritesResponse";

export const getAllFavorites = async (userSettingId:string|null) => {
    if (userSettingId){
        try {
            const bootstrapped = await consumeEarlyAppShellBootstrapSlice<unknown[]>("favorites");
            if (Array.isArray(bootstrapped)) return bootstrapped;
            const favoritesAll = await getJson("/api/favorites/getFavorites")
            return selectFavorites(favoritesAll);
        } catch (error) {
            console.error("Error getting Assignees and Members:", error);
            throw error;
        }

    }
    return [];
}




