import { NextRequest } from "next/server";

import {
  getGoogleCalendarPrincipal,
  noStore,
  trustedMutationOrigin,
} from "@/app/api/google-calendar/_lib";
import {
  getGoogleCalendarConnection,
  requestGoogleCalendarDisconnect,
  setGoogleCalendarSyncEnabled,
} from "@/lib/googleCalendar/connection";
import { calendarSyncSchema } from "@/lib/api/bodySchemas";
import type { UserId } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function principal(request: NextRequest) {
  const result = await getGoogleCalendarPrincipal(request);
  if (result.status === "unauthorized")
    return { response: noStore({ error: "Unauthorized" }, 401) };
  if (result.status === "error")
    return {
      response: noStore({ error: "Google Calendar is unavailable" }, 503),
    };
  return { userId: result.userId as UserId, source: result.source };
}

export async function GET(request: NextRequest) {
  const auth = await principal(request);
  if ("response" in auth) return auth.response;
  try {
    return noStore({
      connection: await getGoogleCalendarConnection(auth.userId),
    });
  } catch (error) {
    console.error("Google Calendar connection read failed", error);
    return noStore({ error: "Google Calendar is unavailable" }, 503);
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await principal(request);
  if ("response" in auth) return auth.response;
  if (auth.source !== "cli-bearer" && !trustedMutationOrigin(request))
    return noStore({ error: "Forbidden" }, 403);
  const parsed = calendarSyncSchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn("[google-calendar/connection] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
      return null;
    }),
  );
  if (!parsed.success) return noStore({ error: "Invalid request" }, 400);
  try {
    const found = await setGoogleCalendarSyncEnabled(
      auth.userId,
      parsed.data.syncEnabled,
    );
    return found
      ? noStore({ success: true })
      : noStore({ error: "Google Calendar is not connected" }, 404);
  } catch (error) {
    console.error("Google Calendar setting update failed", error);
    return noStore({ error: "Could not update Google Calendar" }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await principal(request);
  if ("response" in auth) return auth.response;
  if (auth.source !== "cli-bearer" && !trustedMutationOrigin(request))
    return noStore({ error: "Forbidden" }, 403);
  try {
    await requestGoogleCalendarDisconnect(auth.userId);
    return noStore({ success: true });
  } catch (error) {
    console.error("Google Calendar disconnect failed", error);
    return noStore({ error: "Could not disconnect Google Calendar" }, 503);
  }
}
