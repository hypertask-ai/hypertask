import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => (await import("@/lib/api/project-writes/views/smart-split")).POST,
  PATCH: async () => (await import("@/lib/api/project-writes/views/smart-split")).PATCH,
  DELETE: async () => (await import("@/lib/api/project-writes/views/smart-split")).DELETE,
});
