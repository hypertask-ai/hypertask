import type { setTaskDueDate, setTaskStartDate } from "@/lib/api/typedClient";
import {
  fetchUserPreference,
  USER_PREFERENCES_QUERY_KEY,
} from "@/hooks/General/useGetUserPreferences";
import type { QueryClient } from "@tanstack/react-query";
import { shareLinkRoute } from "@/lib/constants/APIRouteConstants";
import { IAgent, IAssignees, IComment, IUser } from "@/models/model";
import { TaskShareType } from "@prisma/client";
import { getTaskDetailMeta, hasSessionCookie } from "@/utils/api/global/apiHelpers/getTaskDetailMeta";
import { getJsonWithResponse, postJsonWithResponse, putJsonWithResponse } from "@/lib/httpClient";
import { uploadFilesViaApi } from "@/lib/storage/uploadViaApi";
import {
  markTaskDetailPhase,
  TASK_DETAIL_COMMENTS_REQUEST_MARK,
} from "@/lib/analytics/taskDetailPhaseTimings";

export const getDraftsHelper= async(taskId:number, userId:number )=>{
  try {
    const requestBody=  {
      taskId:taskId,
      userId:userId,
    }
    const response = await postJsonWithResponse("/api/drafts/getDrafts",requestBody)
    if (response.status===200)  return response.data
    
  } catch (error) {
    console.log("🚀 ~ updateDraft ~ error:", error)
    
  }
}

const pendingDraftSources: Record<string, AbortController | undefined> = Object.create(null);
const draftGenerations = new Map<string, number>();
let globalDraftGeneration = 0;
const draftKey = (taskId: number, type: unknown) => `${taskId}:${String(type)}`;

export const cancelPendingDraftUpdates = (taskId?: number, type?: unknown) => {
  if (taskId != null && type != null) {
    const key = draftKey(taskId, type);
    draftGenerations.set(key, (draftGenerations.get(key) ?? 0) + 1);
    pendingDraftSources[key]?.abort("Canceled before description save");
    pendingDraftSources[key] = undefined;
    return;
  }
  globalDraftGeneration += 1;
  for (const key of Object.keys(pendingDraftSources)) {
    pendingDraftSources[key]?.abort("Canceled before description save");
    pendingDraftSources[key] = undefined;
  }
};

export const updateDraftHelper = async (projectId:number, taskId: number, userId: number, type: any,content:string|undefined, draftId?: number, baseTaskUpdatedAt?: string | Date | null) => {
 const key = draftKey(taskId, type);
 try {
    const requestBody = {
      taskId: taskId,
      draftId: draftId,
      userId: userId,
      type: type,
      content:content,
      projectId,
      clientUpdatedAt: Date.now(),
      ...(baseTaskUpdatedAt != null ? { baseTaskUpdatedAt: baseTaskUpdatedAt instanceof Date ? baseTaskUpdatedAt.toISOString() : baseTaskUpdatedAt } : {}),
    };

    pendingDraftSources[key]?.abort('Operation canceled due to new request.');

    const globalGen = globalDraftGeneration;
    const keyGen = (draftGenerations.get(key) ?? 0) + 1;
    draftGenerations.set(key, keyGen);

    const source = new AbortController();
    pendingDraftSources[key] = source;

    try {
      const response = await postJsonWithResponse("/api/drafts/updateDraft", requestBody, { signal: source.signal }).catch((error) => {
        if (source.signal.aborted) return undefined;
        throw error;
      });

      if (globalGen !== globalDraftGeneration || draftGenerations.get(key) !== keyGen) return undefined;

      if (response?.status === 200) return response;
    } finally {
      if (pendingDraftSources[key] === source) pendingDraftSources[key] = undefined;
    }
 } catch (error) {
    console.log("🚀 ~ updateDraft ~ error:", error);
    throw error;
 }
  return undefined;
};


  export const fetchCommentsHelper = async (taskId:number, userId:number, queryClient?: QueryClient) => {
    markTaskDetailPhase(TASK_DETAIL_COMMENTS_REQUEST_MARK);
    const response = await fetch(`/api/comments/getByTask?taskId=${taskId}`);
    const prefResponse = queryClient
      ? await queryClient.ensureQueryData({
          queryKey: USER_PREFERENCES_QUERY_KEY,
          queryFn: () => fetchUserPreference(),
          staleTime: 5 * 60 * 1000,
        })
      : await fetchUserPreference();
    const stack = prefResponse?.commentsStacked || false
    const data = await response.json()
    const comments = Array.isArray(data) ? data : data?.comments ?? [];
    const lastReadAt = Array.isArray(data) ? null : data?.lastReadAt ?? null;
    const agentRunActivities = Array.isArray(data?.agentRunActivities)
      ? data.agentRunActivities
      : [];
    const initialMap: any = {};

    comments.slice(0, -1).map((item: IComment, index: number) => {
      let pinned : boolean | undefined = undefined;
      if(item.savedContent && item.savedContent.length>0){
        pinned =  item.savedContent.find(
          (sc) => sc.type === "Public"
        ) ? false
        : true;
      }
      initialMap[index] = pinned ?? item.seen?.includes(userId)? stack: false;
  })
  return {comments,stacked:initialMap,lastReadAt,agentRunActivities}
  
} 

export const getScrollSetting = async () => {
  try {
    const response = await getJsonWithResponse(
      "/api/users/scrollSettings/getScrollSetting"
    );
    if (response.status == 200) {
      console.log(
        "🚀 ~ getScrollSetting",
        response?.data?.res[0]?.scrollSetting
      );
      return { setting: response?.data?.res[0]?.scrollSetting };
    } else {
      console.log("error occured");
      return { stack: undefined };
    }
  } catch (error) {
    console.log(error);
  }
  return undefined;
};

export interface commentBody {
   text: string;
    creatorId: number;
    commentId: string | undefined;
    taskId: number;
  attachments?: Array<{
    fileType: string;
    fileSource: string;
    fileName: string;
    fileSize?: string | null;
  }>;
  replaceAttachments?: boolean;
}

export const fetchAssignedUsers = async (taskId: number) => {
  const response = await fetch(`/api/assignees/getAll?taskId=${taskId}`);

  if (response.status === 200) {
    const data = await response.json();
    if (data) {
      let assignees: (IUser | IAgent)[] = [];
      assignees = data.map((item: IAssignees) => {
        if (item.agent !== null) return item.agent;
        if (item.user !== null) return item.user;
        return undefined;
      });
      return assignees;
    }
  }
  return [];
};


export const getAllFollowers = async(taskId:number) => {

  try {
    if (!hasSessionCookie()) {
      const legacy = await postJsonWithResponse("/api/follower/getFollower", { taskId });
      return legacy.data ?? [];
    }
    const meta = await getTaskDetailMeta(taskId);
    return meta.followers ?? [];
  } catch {
    return [];
  }
}

export const updateComment = async(updatedComment:commentBody,resultUrls:any[], commentId?:string) => {

  console.log("🚀 ~ file: index.ts:48 ~ updateComment ~ resultUrls:", resultUrls)
  const response = await putJsonWithResponse("/api/comments/updateComment", updatedComment )
  await putJsonWithResponse("/api/urls/addIntoTask", { urlsToAdd: resultUrls, commentId: commentId })

  return response

}

export const updateTask = async(updatedTaskBody:any, otherPayload?:any, mode?:string, concurrency?: { expectedUpdatedAt?: string | Date; expectedDescription?: string; expectedTitle?: string })=>{
  const response = await putJsonWithResponse('/api/tasks/single', {
    newTask: updatedTaskBody,
    ...(concurrency?.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: concurrency.expectedUpdatedAt instanceof Date ? concurrency.expectedUpdatedAt.toISOString() : concurrency.expectedUpdatedAt } : {}),
    ...(concurrency?.expectedDescription !== undefined ? { expectedDescription: concurrency.expectedDescription } : {}),
    ...(concurrency?.expectedTitle !== undefined ? { expectedTitle: concurrency.expectedTitle } : {}),
  })
  
  if (otherPayload && mode==="SaveDescription"){
    putJsonWithResponse(`/api/urls/addIntoTaskDesc`,otherPayload )
  }
  return response
}

export async function base64ToFile(
  base64String: string,
  filename: string
): Promise<string> {
  const fileName = Date.now();
  const [meta, base64Payload] = base64String.split(",");
  const mimeMatch = meta?.match(/data:(.*?);base64/);
  const mimeType = mimeMatch?.[1] ?? "application/octet-stream";
  const binary = atob(base64Payload ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const file = new File([bytes], `${fileName}-${filename}`, { type: mimeType });
  const urls = await uploadFilesViaApi([file]);
  return urls[0];
}

export async function uploadDocumentsToS3(
  fileItems: File[],
  _taskId: number
): Promise<string[]> {
  return uploadFilesViaApi(fileItems);
}


export async function setDueDateApiHandler(
  dueDate:Date|undefined,
  taskId:number,
  typedWrite?: typeof setTaskDueDate
){
  try {
    const result = typedWrite ? await typedWrite({ taskId, dueDate }) : await postJsonWithResponse("/api/tasks/setDueDate", {
      taskId,
      dueDate
    });
    return (result.data);
  } catch (error) {
  console.log("🚀 ~ error:", error)
  }
}

export async function setStartDateApiHandler(
  startDate: Date | undefined,
  taskId: number,
  typedWrite?: typeof setTaskStartDate,
  onError?: (error: unknown) => void
) {
  try {
    const result = typedWrite ? await typedWrite({ taskId, startDate: startDate ?? null }) : await postJsonWithResponse("/api/tasks/setStartDate", {
      taskId,
      startDate: startDate ?? null,
    });
    return result.data;
  } catch (error) {
    console.log("🚀 ~ setStartDateApiHandler ~ error:", error);
    onError?.(error);
  }
}

export async function setRecurrenceApiHandler(
  recurrence: string | null,
  taskId: number
) {
  try {
    const result = await postJsonWithResponse("/api/tasks/setRecurrence", {
      taskId,
      recurrence,
    });
    return result.data;
  } catch (error) {
    console.log("🚀 ~ setRecurrenceApiHandler ~ error:", error);
  }
}


interface IAssignToMultipleApiHandler{
  assignerId:number;
  taskId:number;
  userIds:number[];
  currentUser:IUser
}
export const assignToMultipleApiHandler = async({assignerId, taskId, userIds, currentUser}:IAssignToMultipleApiHandler)=>{
  try {
    const response = await postJsonWithResponse("/api/assignees/assign", {
      userId: currentUser.id,
      taskId,
      assigner: currentUser,
      mode:"multiple",
      userIds
    });
    if (response.status===200) return response.data
  } catch (error) {
    console.log("🚀 ~ assignToMultipleApiHandler ~ error:", error)
    
  }
}

export const getTaskShareLink = async (
  taskId: number,
  projectId: number,
  userId: number
) => {
  const response = await postJsonWithResponse(shareLinkRoute, {
    taskId,
    projectId,
    userId,
  });
  if (response.status === 200) return response.data.data;
  else return undefined;
};

export const updateTaskShareLink = async (
  shareId: string,
  type: TaskShareType
) => {
  const response = await putJsonWithResponse(shareLinkRoute, {
    shareId,
    newType: type,
  });
  if (response.status === 200) return response.data.data;
  else return undefined;
};
