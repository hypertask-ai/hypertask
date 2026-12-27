import { NextResponse } from "next/server";
import { logDesktopCliAuthorization } from "@/lib/auth/desktopCliTokenUser";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getFavoritesForUser } from "@/utils/controllers/favorites/getAll";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request.headers);
  if (!session) return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });

  const respond = (body: unknown, status: number) => {
    logDesktopCliAuthorization(session, "shared-session", status, { url: new URL(request.url).pathname, method: request.method });
    return NextResponse.json(body, { status });
  };
  try {
    return respond(await getFavoritesForUser(session.userId), 200);
  } catch (error) {
    console.error("[favorites/getFavorites] request failed", error instanceof Error ? error.name : "unknown");
    return respond({ message: "Unable to load favorites" }, 400);
  }
}

const methodNotAllowed = async () => NextResponse.json({ message: "Method not allowed" }, { status: 405 });

export { methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT, methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS };
