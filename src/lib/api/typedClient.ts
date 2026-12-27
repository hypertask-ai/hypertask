import { getJsonWithResponse, postJsonWithResponse, type JsonResponse } from "@/lib/httpClient";
import { httpClient } from "@/lib/api/httpClient";
import * as taskWrites from "@/lib/api/contracts/taskWrites";
import * as sectionWrites from "@/lib/api/contracts/sectionWrites";
import * as notificationWrites from "@/lib/api/contracts/notificationWrites";
import { z } from "zod";

import {
  boardDetailBodySchema,
  boardDetailResponseSchema,
  boardReadErrorSchema,
  descriptionVersionsPathSchema,
  descriptionVersionsResponseSchema,
  taskCycleQuerySchema,
  taskCycleResponseSchema,
  type BoardDetailBody,
  type TaskCycleQuery,
} from "@/lib/api/contracts/taskReads";
import { apiReadErrorSchema,
  aiChatChangeLogResponseSchema,
  boardMemoryResponseSchema,
  skillsListResponseSchema,
  type AiChatChangeLogQuery,
  type AiChatChangeLogResponse,
  type BoardMemoryResponse,
  type SkillsListQuery,
  type SkillsListResponse,
} from "@/lib/api/contracts/settingsReads";

import { boardMemoryRoute } from "@/lib/constants/APIRouteConstants";
import type { ProjectId, TaskId } from "@/lib/ids";

export async function getBoardMemory(projectId: ProjectId | number): Promise<JsonResponse<BoardMemoryResponse>> {
  const response = await getJsonWithResponse<BoardMemoryResponse>(`${boardMemoryRoute}?${new URLSearchParams({ projectId: String(projectId) })}`, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  const result = boardMemoryResponseSchema.safeParse(response.data);
  if (result.success) {
    response.data = result.data;
  } else {
    console.warn("Typed API contract mismatch: getBoardMemory", result.error.issues);
  }
  return response;
}

export async function listSkills(params: SkillsListQuery): Promise<JsonResponse<SkillsListResponse>> {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null).map(([key, value]) => [key, String(value)]));
  const response = await getJsonWithResponse<SkillsListResponse>(`/api/ai/skills${query.size ? `?${query}` : ""}`, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  const result = skillsListResponseSchema.safeParse(response.data);
  if (result.success) {
    response.data = result.data;
  } else {
    console.warn("Typed API contract mismatch: listSkills", result.error.issues);
  }
  return response;
}

export async function getAiChatChangeLog(params: AiChatChangeLogQuery): Promise<JsonResponse<AiChatChangeLogResponse>> {
  const query = new URLSearchParams({ teamId: params.teamId });
  const response = await getJsonWithResponse<AiChatChangeLogResponse>(`/api/teams/ai-chat-change-log?${query}`, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  const result = aiChatChangeLogResponseSchema.safeParse(response.data);
  if (result.success) {
    response.data = result.data;
  } else {
    console.warn("Typed API contract mismatch: getAiChatChangeLog", result.error.issues);
  }
  return response;
}

export type ReadRouteDescriptor<Path extends z.ZodType = z.ZodType> = {
  method: "GET" | "POST";
  pathParams: Path;
  path: (params: z.input<Path>) => string;
  query: z.ZodType;
  body: z.ZodType;
  success: z.ZodType;
  validate?: "sync" | "deferred";
  errors: Record<number, z.ZodType>;
};

export const descriptionVersionsRoute = {
  method: "GET",
  pathParams: descriptionVersionsPathSchema,
  path: ({ taskId }) => `/api/tasks/${taskId}/description-versions`,
  query: z.undefined(),
  body: z.undefined(),
  success: descriptionVersionsResponseSchema,
  errors: { 400: apiReadErrorSchema, 401: apiReadErrorSchema, 404: apiReadErrorSchema, 500: apiReadErrorSchema },
} satisfies ReadRouteDescriptor<typeof descriptionVersionsPathSchema>;

export const taskCycleRoute = {
  method: "GET",
  pathParams: z.undefined(),
  path: () => "/api/tasks/cycle",
  query: taskCycleQuerySchema,
  body: z.undefined(),
  success: taskCycleResponseSchema,
  errors: { 400: apiReadErrorSchema, 401: apiReadErrorSchema, 404: apiReadErrorSchema, 500: apiReadErrorSchema },
} satisfies ReadRouteDescriptor;

export const boardDetailRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/projects/boardTasks",
  query: z.undefined(),
  body: boardDetailBodySchema,
  success: boardDetailResponseSchema,
  validate: "deferred",
  errors: { 400: boardReadErrorSchema, 401: boardReadErrorSchema, 403: boardReadErrorSchema, 405: boardReadErrorSchema },
} satisfies ReadRouteDescriptor;

function validateRead<Schema extends z.ZodType>(name: string, schema: Schema, data: z.output<Schema>, validate: ReadRouteDescriptor["validate"] = "sync"): z.output<Schema> {
  if (validate === "deferred") {
    if (typeof window !== "undefined") {
      const check = () => { validateRead(name, schema, data); };
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(check, { timeout: 1000 });
      } else {
        window.setTimeout(check, 0);
      }
    }
    return data;
  }
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  console.warn(`Typed API contract mismatch: ${name}`, result.error.issues);
  return data;
}

export async function getDescriptionVersions(taskId: TaskId | number, signal?: AbortSignal) {
  const route = descriptionVersionsRoute;
  const response = await getJsonWithResponse<z.output<typeof route.success>>(route.path({ taskId }), {
    signal,
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("getDescriptionVersions", route.success, response.data);
  return response;
}

export async function getTaskCycle(params: TaskCycleQuery, signal?: AbortSignal) {
  const route = taskCycleRoute;
  const query = new URLSearchParams({ taskId: String(params.taskId) });
  if (params.query) query.set("query", params.query);
  if (params.cursor !== undefined) query.set("cursor", String(params.cursor));
  const response = await fetch(`${route.path()}?${query}`, {
    signal,
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  if (!response.ok) {
    const data = await response.json().catch((error: unknown) => {
      console.warn("getTaskCycle: unreadable error response", { errorName: error instanceof Error ? error.name : "UnknownError" });
      return {};
    });
    throw Object.assign(new Error("Unable to load cycles"), { status: response.status, response: { status: response.status, data } });
  }
  return validateRead("getTaskCycle", route.success, await response.json());
}

export async function getBoardDetail(body: BoardDetailBody, signal?: AbortSignal) {
  const route = boardDetailRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    signal,
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("getBoardDetail", route.success, response.data, route.validate);
  return response;
}

type WriteRouteDescriptor = Omit<ReadRouteDescriptor, "method"> & { method: "GET" | "POST" | "PUT" };

export const moveTaskRoute = {
  method: "PUT",
  pathParams: z.undefined(),
  path: () => "/api/tasks/moveTask",
  query: z.undefined(),
  body: taskWrites.moveTaskBodySchema,
  success: taskWrites.moveTaskResponseSchema,
  validate: "deferred",
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskDueDateRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/tasks/setDueDate",
  query: z.undefined(),
  body: taskWrites.dueDateBodySchema,
  success: taskWrites.taskPropertyResponseSchema,
  validate: "deferred",
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskStartDateRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/tasks/setStartDate",
  query: z.undefined(),
  body: taskWrites.startDateBodySchema,
  success: taskWrites.taskPropertyResponseSchema,
  validate: "deferred",
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskWaitingOnRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/tasks/waiting-on",
  query: z.undefined(),
  body: taskWrites.waitingOnBodySchema,
  success: taskWrites.waitingOnResponseSchema,
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskPriorityRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/priority/setPriority",
  query: z.undefined(),
  body: taskWrites.priorityBodySchema,
  success: taskWrites.priorityResponseSchema,
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskEstimateRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/estimate/setEstimate",
  query: z.undefined(),
  body: taskWrites.estimateBodySchema,
  success: taskWrites.estimateResponseSchema,
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskAssigneeRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/assignees/assign",
  query: z.undefined(),
  body: taskWrites.assigneeBodySchema,
  success: taskWrites.assigneeResponseSchema,
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const taskLabelRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/labels/assignLabel",
  query: z.undefined(),
  body: taskWrites.labelBodySchema,
  success: taskWrites.labelResponseSchema,
  errors: { 400: taskWrites.taskWriteErrorSchema, 401: taskWrites.taskWriteErrorSchema, 403: taskWrites.taskWriteErrorSchema, 404: taskWrites.taskWriteErrorSchema, 405: taskWrites.taskWriteErrorSchema, 409: taskWrites.taskWriteErrorSchema, 500: taskWrites.taskWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export async function setTaskDueDate(body: taskWrites.DueDateBody) {
  const route = taskDueDateRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("setTaskDueDate", route.success, response.data, route.validate);
  return response;
}

export async function setTaskStartDate(body: taskWrites.StartDateBody) {
  const route = taskStartDateRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("setTaskStartDate", route.success, response.data, route.validate);
  return response;
}

export async function setTaskWaitingOn(body: taskWrites.WaitingOnBody) {
  const route = taskWaitingOnRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("setTaskWaitingOn", route.success, response.data);
  return response;
}

export async function setTaskPriority(body: taskWrites.PriorityBody) {
  const route = taskPriorityRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("setTaskPriority", route.success, response.data);
  return response;
}

export async function setTaskEstimate(body: taskWrites.EstimateBody) {
  const route = taskEstimateRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("setTaskEstimate", route.success, response.data);
  return response;
}

export async function assignTaskUser(body: taskWrites.AssigneeBody) {
  const route = taskAssigneeRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("assignTaskUser", route.success, response.data);
  return response;
}

export async function assignTaskLabel(body: taskWrites.LabelBody) {
  const route = taskLabelRoute;
  const response = await httpClient.post<z.output<typeof route.success>>(route.path().slice(4), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("assignTaskLabel", route.success, response.data);
  return response;
}

export async function moveTask(body: taskWrites.MoveTaskBody) {
  return fetch(moveTaskRoute.path(), {
    method: moveTaskRoute.method,
    headers: { "Content-Type": "application/json", "X-Hypertask-Client": "htpr-6925" },
    body: JSON.stringify(body),
  });
}

export async function readMoveTaskResponse(response: Response): Promise<z.output<typeof moveTaskRoute.success>> {
  return validateRead("moveTask", moveTaskRoute.success, await response.json(), moveTaskRoute.validate);
}

export const sectionCreateRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/section/create",
  query: z.undefined(),
  body: sectionWrites.createSectionBodySchema,
  success: sectionWrites.createSectionResponseSchema,
  errors: { 400: sectionWrites.sectionWriteErrorSchema, 401: sectionWrites.sectionWriteErrorSchema, 403: sectionWrites.sectionWriteErrorSchema, 404: sectionWrites.sectionWriteErrorSchema, 405: sectionWrites.sectionWriteErrorSchema, 500: sectionWrites.sectionCreateServerErrorSchema },
} satisfies WriteRouteDescriptor;

export const sectionUpdateRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/section/update",
  query: z.undefined(),
  body: sectionWrites.updateSectionBodySchema,
  success: sectionWrites.updateSectionResponseSchema,
  errors: { 400: sectionWrites.sectionWriteErrorSchema, 401: sectionWrites.sectionWriteErrorSchema, 403: sectionWrites.sectionWriteErrorSchema, 404: sectionWrites.sectionWriteErrorSchema, 405: sectionWrites.sectionWriteErrorSchema, 500: sectionWrites.sectionWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const notificationSeenRoute = {
  method: "GET",
  pathParams: z.undefined(),
  path: () => "/api/notifications/markAsUnseen",
  query: notificationWrites.notificationSeenQuerySchema,
  body: z.undefined(),
  success: notificationWrites.notificationResponseSchema,
  errors: { 400: notificationWrites.notificationWriteErrorSchema, 401: notificationWrites.notificationWriteErrorSchema, 403: notificationWrites.notificationWriteErrorSchema, 404: notificationWrites.notificationWriteErrorSchema, 405: notificationWrites.notificationWriteErrorSchema, 500: notificationWrites.notificationWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const notificationArchiveRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/notifications/markAsDone",
  query: z.undefined(),
  body: notificationWrites.notificationArchiveQuerySchema,
  success: notificationWrites.notificationResponseSchema,
  errors: { 400: notificationWrites.notificationWriteErrorSchema, 401: notificationWrites.notificationWriteErrorSchema, 403: notificationWrites.notificationWriteErrorSchema, 404: notificationWrites.notificationWriteErrorSchema, 405: notificationWrites.notificationWriteErrorSchema, 500: notificationWrites.notificationWriteErrorSchema, 409: notificationWrites.notificationWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export const notificationUnarchiveRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/notifications/unArchiveNotificationById",
  query: z.undefined(),
  body: notificationWrites.notificationUnarchiveBodySchema,
  success: notificationWrites.notificationResponseSchema,
  errors: { 400: notificationWrites.notificationWriteErrorSchema, 401: notificationWrites.notificationWriteErrorSchema, 403: notificationWrites.notificationWriteErrorSchema, 404: notificationWrites.notificationWriteErrorSchema, 405: notificationWrites.notificationWriteErrorSchema, 500: notificationWrites.notificationUnarchiveErrorSchema },
} satisfies WriteRouteDescriptor;

export const notificationBulkArchiveRoute = {
  method: "POST",
  pathParams: z.undefined(),
  path: () => "/api/notifications/(un)archiveBulk",
  query: z.undefined(),
  body: notificationWrites.notificationBulkArchiveBodySchema,
  success: notificationWrites.notificationBulkArchiveResponseSchema,
  errors: { 400: notificationWrites.notificationWriteErrorSchema, 401: notificationWrites.notificationWriteErrorSchema, 403: notificationWrites.notificationWriteErrorSchema, 404: notificationWrites.notificationWriteErrorSchema, 405: notificationWrites.notificationWriteErrorSchema, 500: notificationWrites.notificationWriteErrorSchema },
} satisfies WriteRouteDescriptor;

export async function createSection(body: sectionWrites.CreateSectionBody) {
  const route = sectionCreateRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("createSection", route.success, response.data);
  return response;
}

export async function updateSection(body: sectionWrites.UpdateSectionBody) {
  const route = sectionUpdateRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("updateSection", route.success, response.data);
  return response;
}

export async function unarchiveNotification(body: notificationWrites.NotificationUnarchiveBody) {
  const route = notificationUnarchiveRoute;
  const response = await postJsonWithResponse<z.output<typeof route.success>>(route.path(), body, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("unarchiveNotification", route.success, response.data);
  return response;
}

export async function setNotificationSeen(query: notificationWrites.NotificationSeenQuery) {
  const route = notificationSeenRoute;
  const response = await getJsonWithResponse<z.output<typeof route.success>>(`${route.path()}?notificationId=${query.notificationId}&seen=${query.seen}`, {
    headers: { "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("setNotificationSeen", route.success, response.data);
  return response;
}

export async function toggleNotificationArchive(query: notificationWrites.NotificationArchiveQuery, headers: Record<string, string>) {
  const route = notificationArchiveRoute;
  const response = await fetch(route.path(), {
    method: route.method,
    headers: { ...headers, "Content-Type": "application/json", "X-Hypertask-Client": "htpr-6925" },
    body: JSON.stringify(query),
  });
  if (response.ok) {
    try {
      validateRead("toggleNotificationArchive", route.success, await response.clone().json());
    } catch (error) {
      console.warn("Typed API contract mismatch: toggleNotificationArchive", error);
    }
  }
  return response;
}

export async function archiveNotifications(body: notificationWrites.NotificationBulkArchiveBody, headers: Record<string, string>) {
  const route = notificationBulkArchiveRoute;
  const response = await httpClient.post<z.output<typeof route.success>>(route.path().slice(4), body, {
    headers: { ...headers, "X-Hypertask-Client": "htpr-6925" },
  });
  response.data = validateRead("archiveNotifications", route.success, response.data);
  return response;
}
