import { postJson } from "@/lib/httpClient";

export const deleteTaskAPI = async (taskId: number) => {
  try {
    const taskDelete = await postJson(
      `/api/queues/tasks/taskDeleteReminder`,
      {
        taskId,
      }
    );
    return taskDelete;
  } catch (error) {
    console.log("🚀 ~ deleteTaskAPI ~ error:", error);
    throw error;
  }
};
