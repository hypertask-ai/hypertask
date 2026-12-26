export const MCP_RATE_LIMIT_WINDOW_SECONDS = 60

export type McpRateLimitDecision = {
  limited: boolean
  retryAfterSeconds: number
  limit: number
  remaining: number
  resetAtSeconds: number
}

export function decideMcpRateLimit(
  countInWindow: number,
  limit: number,
  windowStartSeconds: number,
  nowSeconds: number,
  windowSeconds: number = MCP_RATE_LIMIT_WINDOW_SECONDS
): McpRateLimitDecision {
  const limited = countInWindow > limit
  const resetAtSeconds = windowStartSeconds + windowSeconds
  const retryAfterSeconds = limited ? Math.max(resetAtSeconds - nowSeconds, 1) : 0
  return { limited, retryAfterSeconds, limit, remaining: Math.max(limit - countInWindow, 0), resetAtSeconds }
}
