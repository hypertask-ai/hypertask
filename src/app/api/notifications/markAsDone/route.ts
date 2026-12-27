import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: async () => (await import("@/lib/api/notification-writes/mark-done")).GET,
  POST: async () => (await import("@/lib/api/notification-writes/mark-done")).POST,
});
