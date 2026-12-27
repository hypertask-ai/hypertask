import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: async () => (await import("@/lib/api/task-writes/task-read")).GET,
}, {
  methodNotAllowed: { message: "Method not allowed." },
  responseHeaders: { "Cache-Control": "private, no-store", Vary: "Cookie" },
});
