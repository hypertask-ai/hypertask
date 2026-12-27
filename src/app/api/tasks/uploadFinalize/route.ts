import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => (await import("@/lib/api/task-writes/upload-finalize")).POST,
}, {
  methodNotAllowed: { error: "Method not allowed" },
});
