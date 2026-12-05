import { notifyError } from "@/lib/errors/userError";
import { putJson } from "@/lib/httpClient";

let pendingMoves = 0;
export const pendingBoardMoves = () => pendingMoves;

export default async function moveTaskHandler(
  section_title: string,
  newSecId: number,
  taskId: number,
  ranking: string,
  projectId: number,
) {
  pendingMoves += 1;
  try {
    await putJson("/api/tasks/moveTask", {
      section_title: section_title,
      sectionId: newSecId,
      taskId: taskId,
      ranking: ranking,
      projectId: projectId,
    });

    return true;
  } catch (error: any) {
    notifyError(error, { action: "move-task", fallback: "Unable to move task" });
    return false;
  } finally {
    pendingMoves -= 1;
  }
}
