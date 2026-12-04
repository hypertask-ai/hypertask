import type { ArchiveBoardScope } from "@/store";
import type { INotification, IProject, ITask } from "@/models/model";

export const ARCHIVED_PAGE_SIZE = 50;

export type ArchivedProjectCount = {
    projectId: number;
    name: string;
    count: number;
};

export type ArchivedMeta = {
    total: number;
    byProject: ArchivedProjectCount[];
};

const readJson = async <T>(path: string): Promise<T> => {
    const response = await fetch(path);
    if (!response.ok) {
        throw new Error(`Request failed with status ${response.status}`);
    }
    return (await response.json()) as T;
};

export const getArchivedProjects = async (id: number) => {
    return readJson<IProject[]>(`/api/projects/getArchived?userId=${id}`);
};

export const getAllArchives = async (
    userId: number,
    cursorId: number | string = 0,
    projectId?: number | null,
    boardScope: ArchiveBoardScope = "active",
    q?: string
) => {
    const params = new URLSearchParams({
        userId: userId.toString(),
        cursor: cursorId.toString(),
        boardScope,
    });

    if (projectId) params.set("projectId", projectId.toString());
    if (q?.trim()) params.set("q", q.trim());

    return readJson<ITask[]>(`/api/tasks/getArchivedTasks?${params.toString()}`);
};

export const getArchivedTasksMeta = async (
    userId: number,
    projectId?: number | null,
    boardScope: ArchiveBoardScope = "active"
): Promise<ArchivedMeta> => {
    const params = new URLSearchParams({
        userId: userId.toString(),
        mode: "meta",
        boardScope,
    });

    if (projectId) params.set("projectId", projectId.toString());

    return readJson<ArchivedMeta>(`/api/tasks/getArchivedTasks?${params.toString()}`);
};

export const getAllInboxArchives = async (
    cursorId: number | string = 0,
    projectId?: number | null,
    boardScope: ArchiveBoardScope = "active",
    q?: string
) => {
    const params = new URLSearchParams({
        cursor: cursorId.toString(),
        boardScope,
    });

    if (projectId) params.set("projectId", projectId.toString());
    if (q?.trim()) params.set("q", q.trim());

    return readJson<INotification[]>(
        `/api/notifications/getAllInbox?${params.toString()}`
    );
};

export const getArchivedInboxMeta = async (
    projectId?: number | null,
    boardScope: ArchiveBoardScope = "active"
): Promise<ArchivedMeta> => {
    const params = new URLSearchParams({
        mode: "meta",
        boardScope,
    });

    if (projectId) params.set("projectId", projectId.toString());

    return readJson<ArchivedMeta>(
        `/api/notifications/getAllInbox?${params.toString()}`
    );
};
