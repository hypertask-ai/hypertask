import { decode } from "node:querystring";
import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser, type SessionUser } from "@/lib/auth/getSessionUser";
import { taskReadQuery } from "./read-query";
import type { TaskWriteRequest, TaskWriteRoute } from "./route";

type AppRouteHandler = (request: NextRequest) => Promise<NextResponse>;
type AppMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

const PAGES_BODY_LIMIT_BYTES = 1024 * 1024;

function decodeCookie(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function firstCookieValues(header: string): Record<string, string> {
  const cookies = new Map<string, string>();
  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    const name = pair.slice(0, separator).trim();
    if (cookies.has(name)) continue;
    cookies.set(name, decodeCookie(pair.slice(separator + 1).trim().replace(/^"(.*)"$/, "$1")));
  }
  return Object.fromEntries(cookies);
}

function parsePagesBody(text: string, contentType: string | null): unknown {
  const type = contentType?.split(";", 1)[0].trim().toLowerCase();
  if (type === "application/json" || type === "application/ld+json") return text ? JSON.parse(text) : {};
  return type === "application/x-www-form-urlencoded" ? decode(text) : text;
}

export function appTaskWriteHandlers(
  routes: Partial<Record<AppMethod | "*", () => Promise<TaskWriteRoute>>>,
  options: {
    methodNotAllowed?: unknown;
    responseHeaders?: Record<string, string>;
    authorizationEndpoint?: "mention-search" | "shared-session" | "task-write";
    authenticate?: (headers: Headers) => Promise<SessionUser | null>;
  } = {},
): Record<AppMethod, AppRouteHandler> {
  const handle = async (request: NextRequest, method: AppMethod): Promise<NextResponse> => {
    const loadRoute = routes[method] ?? routes["*"];
    if (!loadRoute) {
      return NextResponse.json(options.methodNotAllowed ?? { message: "Method not allowed" }, { status: 405 });
    }
    const { headers } = request;
    const text = await request.text();
    if (Buffer.byteLength(text) > PAGES_BODY_LIMIT_BYTES) {
      return new NextResponse("Body exceeded 1mb limit", { status: 413 });
    }
    let body: unknown;
    try {
      body = parsePagesBody(text, headers.get("content-type"));
    } catch {
      return new NextResponse("Invalid JSON", { status: 400 });
    }
    const json = async () => body;
    const { pathname, search } = new URL(request.url);
    const url = pathname + search;
    const rawHeaders: NonNullable<TaskWriteRequest["rawHeaders"]> = {};
    headers.forEach((value, name) => { rawHeaders[name] = value; });
    const session = (await (options.authenticate ?? getSessionUser)(headers).catch((error: unknown) => {
      console.warn("[appTaskWriteHandlers] Could not read the session", error instanceof Error ? error.name : "unknown");
      return null;
    })) ?? undefined;
    let status = 500;
    try {
      const route = await loadRoute();
      const response = await route({
        headers, url, method, rawHeaders, json,
        cookies: firstCookieValues(headers.get("cookie") ?? ""),
        query: taskReadQuery({ headers, json, url: request.url }),
      }, session);
      status = response?.status ?? 500;
      if (!response || status === 304) return new NextResponse(null, { status });
      return new NextResponse(status === 204 ? null : await response.text() || null, { status, headers: response.headers });
    } finally {
      if (session?.source === "cli-bearer") {
        const { logDesktopCliAuthorization } = await import("@/lib/auth/desktopCliTokenUser");
        logDesktopCliAuthorization(session, options.authorizationEndpoint ?? "task-write", status, { url, method });
      }
    }
  };
  const bind = (method: AppMethod): AppRouteHandler => async (request) => {
    const response = await handle(request, method);
    for (const [name, value] of Object.entries(options.responseHeaders ?? {})) response.headers.set(name, value);
    return response;
  };
  return {
    GET: bind("GET"), HEAD: bind("HEAD"), POST: bind("POST"), PUT: bind("PUT"),
    PATCH: bind("PATCH"), DELETE: bind("DELETE"), OPTIONS: bind("OPTIONS"),
  };
}
