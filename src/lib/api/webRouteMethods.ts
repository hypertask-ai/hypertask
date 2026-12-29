import apiRouteMethods from '../../generated/api-route-methods.json';
import { createRouteFinder } from '@/lib/mcp/routeTable';

const DECLARED_METHODS = new Map<string, readonly string[]>([
  ['/api/projects/delete', ['POST']],
  ['/api/tasks/create', ['POST']],
  ...['/oauth/token', '/oauth/register', '/oauth/revoke'].map((path) => [path, ['OPTIONS', 'POST']] as const),
]);

const findApiRoute = createRouteFinder(apiRouteMethods);

export function withAutomaticMethods(implemented: readonly string[]): string[] {
  const automatic = implemented.includes('GET') ? ['HEAD', 'OPTIONS'] : ['OPTIONS'];
  return [...new Set([...implemented, ...automatic])].sort();
}

export function allowedWebMethods(pathname: string): readonly string[] | null {
  const path = pathname.replace(/\/$/, '');
  const implemented = findApiRoute(path)?.methods;
  return DECLARED_METHODS.get(path) ?? (implemented?.length ? withAutomaticMethods(implemented) : null);
}
