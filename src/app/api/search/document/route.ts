import { NextResponse } from "next/server";
import { z } from "zod";
import { httpStatusConfig } from "@/lib/configs/http-status.config";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { searchDocuments } from "@/utils/controllers/search/searchDocuments";

const searchBodySchema = z.object({
  searchQuery: z.unknown(),
  projectIds: z.unknown(),
  archive: z.enum(["Normal", "Archive"]).nullish(),
  contextProjectId: z.number().nullish(),
});

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const parsed = searchBodySchema.safeParse(await request.json().catch((error: unknown) => {
      console.warn("[search/document] Could not parse request body", error instanceof Error ? error.name : "unknown");
      return null;
    }));
    if (!parsed.success) return NextResponse.json("Missing Required Data", { status: 400 });
    const { searchQuery, projectIds, archive, contextProjectId } = parsed.data;
    const query = typeof searchQuery === "string" ? searchQuery.trim() : "";
    const boardIds = Array.isArray(projectIds)
      ? [...new Set(projectIds.filter((id): id is number => Number.isInteger(id) && id > 0))]
      : [];
    if (!query || boardIds.length === 0) return NextResponse.json("Missing Required Data", { status: 400 });

    const session = await getSessionUser(request.headers);
    if (!session) {
      return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
    }

    const { status, json } = await searchDocuments(session.userId, query, boardIds, archive ?? null, contextProjectId);
    return status === 204 ? new NextResponse(null, { status }) : NextResponse.json(json, { status });
  } catch (error) {
    console.error("[search/document] request failed", error);
    return NextResponse.json(httpStatusConfig.statusCodes[500].userMessage, { status: 500 });
  }
}

async function methodNotAllowed(): Promise<NextResponse> {
  return NextResponse.json(httpStatusConfig.statusCodes[405].userMessage, { status: 405 });
}

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
