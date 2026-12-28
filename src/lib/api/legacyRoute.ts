import { NextResponse, type NextRequest } from "next/server";

type RouteHandler = (req: NextRequest) => Promise<NextResponse>;

export const res = {
  status: (status: number) => ({ json: (body: unknown) => NextResponse.json(body, { status }) }),
};

export const allMethods = (handler: RouteHandler) => ({
  GET: handler, HEAD: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler, OPTIONS: handler,
});

export async function readJsonBody(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch (error) {
    console.warn("[readJsonBody] Request body is not JSON", error instanceof Error ? error.name : "unknown");
    return undefined;
  }
}
