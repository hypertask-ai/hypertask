import { NextResponse } from "next/server";
import { logDesktopCliAuthorization } from "@/lib/auth/desktopCliTokenUser";
import { getSessionUser, type SessionUser } from "@/lib/auth/getSessionUser";

type ReadResult = { status: number; body: unknown };

export function sharedSessionRead(read: (userId: SessionUser["userId"]) => Promise<ReadResult>) {
  return async (request: Request): Promise<NextResponse> => {
    const session = await getSessionUser(request.headers);
    if (!session) {
      return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
    }
    const { status, body } = await read(session.userId);
    logDesktopCliAuthorization(session, "shared-session", status, {
      url: new URL(request.url).pathname,
      method: request.method,
    });
    return status === 304 ? new NextResponse(null, { status }) : NextResponse.json(body, { status });
  };
}
