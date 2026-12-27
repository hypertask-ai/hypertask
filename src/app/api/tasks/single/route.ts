import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: async () => (await import("@/lib/api/task-writes/single-read-delete")).GET,
  PUT: async () => (await import("@/lib/api/task-writes/update")).PUT,
  DELETE: async () => (await import("@/lib/api/task-writes/single-read-delete")).DELETE,
});
