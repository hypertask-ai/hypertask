import globalConstants from "@/lib/constants"
import { postJson } from "@/lib/httpClient"

const archiveTask = async(taskId:number, status:string, column?: { projectId: number; sectionId: number })=>{
    const archivedResponse = await postJson(globalConstants.archiveUnarchiveTaskRoute, {taskId, status, ...(column ? { column } : {})})
    console.log("🚀 ~ archiveTask ~ archivedResponse:", archivedResponse)
}
export default archiveTask