import routeTable from '../../generated/mcp-routes.json';

export type McpRoute = { methods: readonly string[]; query?: readonly string[] };

const isParameter = (segment: string) => segment.startsWith('{');

const routes = Object.entries<McpRoute>(routeTable)
  .sort(([left], [right]) => (left < right ? -1 : 1))
  .map(([template, route]) => ({ segments: template.split('/'), route }));

export function findMcpRoute(pathname: string): McpRoute | undefined {
  const path = pathname
    .replace(/(?<=.)\/$/, '')
    .replace(/^\/api\/v1(?=\/|$)/, '/api/mcp')
    .split('/');
  return routes.find(({ segments }) =>
    segments.length === path.length &&
    segments.every((segment, index) => (isParameter(segment) ? path[index] !== '' : segment === path[index])),
  )?.route;
}
