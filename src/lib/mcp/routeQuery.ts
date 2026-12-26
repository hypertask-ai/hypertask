import type { NextResponse } from 'next/server';
import { rejectUnknownQueryParams } from '@/lib/mcp/registry/unknown-query-params';
import { findMcpRoute } from '@/lib/mcp/routeTable';

export function rejectUnknownRouteQuery(request: Request): NextResponse | null {
  if (request.method !== 'GET' || !URL.canParse(request.url)) return null;
  const { pathname, searchParams } = new URL(request.url);
  const query = findMcpRoute(pathname)?.query;
  return query ? rejectUnknownQueryParams(searchParams, query, request) : null;
}
