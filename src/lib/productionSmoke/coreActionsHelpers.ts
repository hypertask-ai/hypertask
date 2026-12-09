import { SmokeFailure, safeDetail, commentsFrom, isRecord, classifyUnexpectedResponse, type CoreActionsFixture, type JsonResponse } from "./coreActionsProtocol";

export type CoreActionsSmokeResult = {
  ok: boolean;
  kind: "pass" | "application" | "unrunnable";
  action: string;
  status?: number;
  detail: string;
  steps: string[];
  cleanup: string[];
};

export function createCoreActionsReaders(
  { fetchImpl, baseUrl, cookieHeader, fixture, getSignal }: {
    fetchImpl: typeof fetch; baseUrl: string; cookieHeader: string;
    fixture: CoreActionsFixture; getSignal: () => AbortSignal;
  },
) {
  const request = async (
    action: string,
    path: string,
    init: RequestInit = {},
    accept: readonly number[] = [200],
  ): Promise<JsonResponse> => {
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, baseUrl), {
        ...init,
        redirect: "manual",
        signal: getSignal(),
        headers: {
          Cookie: cookieHeader,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      });
    } catch (error) {
      throw new SmokeFailure(
        "unrunnable",
        action,
        undefined,
        error instanceof Error ? error.message : "network request failed",
        true,
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new SmokeFailure(
        "unrunnable",
        action,
        response.status,
        error instanceof Error
          ? error.message
          : "response body could not be read",
        true,
      );
    }
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (response.headers.get("x-vercel-mitigated") === "challenge") {
      throw new SmokeFailure(
        "unrunnable",
        action,
        response.status,
        "Vercel challenge",
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new SmokeFailure(
        "unrunnable",
        action,
        response.status,
        "test session rejected",
      );
    }
    if (response.status >= 300 && response.status < 400) {
      throw new SmokeFailure(
        "unrunnable",
        action,
        response.status,
        "unexpected redirect",
      );
    }
    if (!accept.includes(response.status)) {
      throw new SmokeFailure(
        classifyUnexpectedResponse(response.status, data),
        action,
        response.status,
        safeDetail(data, Boolean(text)),
      );
    }
    if (text && data === null) {
      throw new SmokeFailure(
        "application",
        action,
        response.status,
        "response was not JSON",
      );
    }
    return { status: response.status, data };
  };

  const getTask = async (action: string) => {
    const { data } = await request(
      action,
      `/api/tasks/single?id=${fixture.taskId}`,
    );
    if (
      Number(data?.id) !== fixture.taskId ||
      Number(data?.projectId) !== fixture.projectId
    ) {
      throw new SmokeFailure(
        "application",
        action,
        200,
        "response did not contain the fixture task",
      );
    }
    return data;
  };

  const getBoardTask = async (action: string) => {
    const { data } = await request(action, "/api/projects/boardTasks", {
      method: "POST",
      body: JSON.stringify({
        projectId: fixture.projectId,
        userId: fixture.userId,
      }),
    });
    const task = Array.isArray(data?.tasks)
      ? data.tasks.find(
          (row: unknown) => isRecord(row) && Number(row.id) === fixture.taskId,
        )
      : null;
    if (!task) {
      throw new SmokeFailure(
        "application",
        action,
        200,
        "fixture task was missing from boardTasks",
      );
    }
    return task;
  };

  const getComments = async (action: string) => {
    const { data } = await request(
      action,
      `/api/comments/getByTask?taskId=${fixture.taskId}`,
    );
    const comments = commentsFrom(data);
    if (!comments) {
      throw new SmokeFailure(
        "application",
        action,
        200,
        "response did not contain a comments array",
      );
    }
    return comments;
  };

  return { request, getTask, getBoardTask, getComments };
}
