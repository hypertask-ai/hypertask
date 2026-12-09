import { postJsonWithResponse } from "@/lib/httpClient";

export const copyMeDontImportMe = async(body:any)=>{
    return postJsonWithResponse ("/api/test/testEndpoint", body)
}

export const addLastActivityAt = async(teamId?:string, userId?:number) => {

        const response = await postJsonWithResponse("/api/activity/addLastActiveAt", {teamId, userId})
        return response;
    
}