import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => (await import("@/lib/api/section-writes/create")).POST,
}, {
  methodNotAllowed: { message: "Method Not Allowed" },
});
