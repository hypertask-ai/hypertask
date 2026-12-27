import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getDesktopCliTokenUser } from "@/lib/auth/desktopCliTokenUser";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: async () => (await import("@/lib/api/task-writes/search-by-param")).GET,
}, {
  authorizationEndpoint: "mention-search",
  authenticate: async (headers) => (await getSessionUser(headers)) ?? (await getDesktopCliTokenUser(headers, "mention-search")),
  methodNotAllowed: { message: "Method not allowed." },
});
