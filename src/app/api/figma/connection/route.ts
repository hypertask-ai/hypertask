import { NextRequest } from "next/server";

import { getFigmaAuthenticatedUser, noStore } from "@/app/api/figma/_lib";
import { getFigmaConnection } from "@/lib/figma/connection";
import { getFigmaOAuthConfig } from "@/lib/figma/oauth";
import type { UserId } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const principal = await getFigmaAuthenticatedUser(request);
  if (principal.status === "unauthorized") {
    return noStore({ error: "Unauthorized" }, 401);
  }
  if (principal.status === "error") {
    return noStore({ error: "Figma connection is unavailable" }, 503);
  }

  try {
    return noStore({
      configured: Boolean(getFigmaOAuthConfig()),
      connection: await getFigmaConnection(principal.userId as UserId),
    });
  } catch (error) {
    console.error("Figma connection read failed", error);
    return noStore({ error: "Figma connection is unavailable" }, 500);
  }
}
