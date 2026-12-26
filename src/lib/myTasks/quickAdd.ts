import type { IProject, IUser } from "@/models/model";
import createNewTaskGloballyAPIHandler from "@/utils/api/global/apiHelpers/createTaskGloballycontroller";
import { getJson } from "@/lib/httpClient";
import type { ProjectId, TaskId, SectionId } from "@/lib/ids";

export type MyTasksQuickAddSectionDefaults = {
  sectionId: SectionId | number;
  sectionTitle: string;
  ranking: string;
};

export {
  myTasksQuickAddLikelyVisible,
  resolveMyTasksQuickAddBoardId,
} from "./quickAddHelpers";

const friendlyHttpError = (error: unknown, fallback: string): Error => {
  if (error && typeof error === "object" && ("response" in error || ("isAxiosError" in error && error.isAxiosError === true))) {
    const { response, code } = error as { response?: { status?: number; data?: { message?: unknown; error?: unknown } }; code?: string };
    const message =
      (typeof response?.data?.message === "string" &&
        response.data.message) ||
      (typeof response?.data?.error === "string" &&
        response.data.error) ||
      fallback;
    return Object.assign(new Error(message), { status: response?.status, code });
  }
  if (error instanceof Error) return error;
  return new Error(fallback);
};

export async function fetchMyTasksQuickAddSectionDefaults(
  projectId: ProjectId | number,
): Promise<MyTasksQuickAddSectionDefaults> {
  let response;
  try {
    response = await getJson(`/api/tasks/createGlobally?projectId=${encodeURIComponent(String(projectId))}&position=top`);
  } catch (error) {
    throw friendlyHttpError(error, "Could not load a column for that board");
  }
  const sectionId = Number(response?.sectionId);
  const ranking = response?.ranking;
  const sectionTitle = response?.section;
  if (
    !Number.isSafeInteger(sectionId) ||
    sectionId <= 0 ||
    typeof ranking !== "string" ||
    typeof sectionTitle !== "string"
  ) {
    throw new Error("Could not load a column for that board");
  }
  return { sectionId, sectionTitle, ranking };
}

export async function createMyTasksQuickAddTask(args: {
  title: string;
  project: Pick<IProject, "id" | "uniqueIdentifier">;
  currentUser: IUser;
  section: MyTasksQuickAddSectionDefaults;
}): Promise<{ id: TaskId | number }> {
  let result;
  try {
    result = await createNewTaskGloballyAPIHandler({
      userId: args.currentUser.id,
      projectId: args.project.id,
      projectIdentifier: args.project.uniqueIdentifier ?? "TASK",
      title: args.title,
      ranking: args.section.ranking,
      sectionId: args.section.sectionId,
      section_title: args.section.sectionTitle,
      assignees: [args.currentUser],
    });
  } catch (error) {
    throw friendlyHttpError(error, "Could not create the task");
  }
  if (result?.error) {
    throw new Error("Could not create the task");
  }
  const id = Number(result?.resposne?.newTask?.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Task was created but the response had no id");
  }
  return { id };
}
