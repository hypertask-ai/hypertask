import { wrapMcpRoute } from "@/lib/mcp/routeWrapper";

export const dynamic = "force-dynamic";

async function notFound() {
  return new Response(null, { status: 404 });
}

export const GET = wrapMcpRoute(notFound);

export const POST = wrapMcpRoute(notFound);
