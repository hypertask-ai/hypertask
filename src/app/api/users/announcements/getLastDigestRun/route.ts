import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9064_LATEST_UPDATES_WEEK_FLAG } from "@/lib/flags/definitions/htpr-9064-latest-updates-week";
import { lastDigestRunAt } from "@/lib/rocketDigest/digest";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function noStore(body: unknown, status = 200) {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: NextRequest) {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) return noStore({ error: "Unauthorized", code: "SESSION_REQUIRED" }, 401);
    if (!(await isFeatureEnabled(HTPR_9064_LATEST_UPDATES_WEEK_FLAG, session.userId))) {
      return noStore({ lastRunAt: null });
    }
    const lastRunAt = await lastDigestRunAt();
    return noStore({ lastRunAt: lastRunAt?.toISOString() ?? null });
  } catch {
    return noStore({ lastRunAt: null });
  }
}
