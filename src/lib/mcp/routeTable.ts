import routeTable from '../../generated/mcp-routes.json';

export type McpRoute = { methods: readonly string[]; query?: readonly string[]; body?: Readonly<Record<string, readonly string[]>> };

const isParameter = (segment: string) => segment.startsWith('{');

export function createRouteFinder(table: Record<string, McpRoute>): (pathname: string) => McpRoute | undefined {
  const routes = Object.entries(table)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([template, route]) => ({ segments: template.split('/'), route }));
  return (pathname) => {
    const path = pathname.replace(/(?<=.)\/$/, '').split('/');
    return routes.find(({ segments }) =>
      segments.length === path.length &&
      segments.every((segment, index) => (isParameter(segment) ? path[index] !== '' : segment === path[index])),
    )?.route;
  };
}

const findRoute = createRouteFinder(routeTable);

export function findMcpRoute(pathname: string): McpRoute | undefined {
  return findRoute(pathname.replace(/^\/api\/v1(?=\/|$)/, '/api/mcp'));
}
