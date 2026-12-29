import { NextResponse } from "next/server";
import { sharedSessionRead } from "@/lib/api/sharedSessionRead";
import { resolvePersonHovercard } from "@/utils/controllers/members/personHovercard";
import { parsePersonHovercardQuery } from "@/utils/controllers/members/personHovercardQuery";

export const runtime = "nodejs";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

export async function GET(request: Request): Promise<NextResponse> {
  const response = await sharedSessionRead(async (userId) => {
    const { searchParams } = new URL(request.url);
    const [projectId, kind, id] = ["projectId", "kind", "id"].map((name) => searchParams.get(name));
    const query = parsePersonHovercardQuery({ projectId, kind, id });
    if (!query) return { status: 400, body: { error: "Invalid person hovercard query" } };
    const result = await resolvePersonHovercard(query.projectId, userId, query.subject);
    if (!result.ok) return { status: result.status, body: { error: result.message } };
    return { status: 200, body: result.profile };
  })(request);
  for (const [name, value] of Object.entries(PRIVATE_HEADERS)) response.headers.set(name, value);
  return response;
}

async function methodNotAllowed(): Promise<NextResponse> {
  const headers = { ...PRIVATE_HEADERS, Allow: "GET" };
  return NextResponse.json({ error: "Method not allowed" }, { status: 405, headers });
}

export {
  methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
