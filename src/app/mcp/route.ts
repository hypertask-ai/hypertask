import { mcpHandler } from '@/lib/mcp-server/handler'
import { methodNotAllowed } from '@/lib/mcp-server/stateless-http'

export const maxDuration = 800

export { mcpHandler as GET, mcpHandler as POST, mcpHandler as DELETE, methodNotAllowed as PUT, methodNotAllowed as PATCH }
