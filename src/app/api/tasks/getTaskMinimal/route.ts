import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

const read = async () => (await import("@/lib/api/task-writes/minimal-read")).READ;

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: read, HEAD: read, POST: read, PUT: read, PATCH: read, DELETE: read, OPTIONS: read,
});
