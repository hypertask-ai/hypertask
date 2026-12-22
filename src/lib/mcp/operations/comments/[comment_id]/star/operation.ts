import { wrapMcpRoute } from '@/lib/mcp/routeWrapper';
import { commentSaveOperation } from '../pin/operation';

export const POST = wrapMcpRoute(commentSaveOperation('star'));
