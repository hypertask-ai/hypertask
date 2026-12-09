import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/redis';
import { checkMcpRateLimit } from '@/lib/mcp/auth';
import { handleMcpTokenRefresh } from '@/lib/mcp/token/refresh';
import { featureFlagCandidateUserIds, isFeatureEnabled } from '@/lib/flags';
import { HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG } from '@/lib/flags/keys';

export const runtime = 'nodejs';

const RATE_KEY_PREFIX = 'mcp_rl:refresh:';
const RATE_WINDOW_SEC = 60;
const LEGACY_REFRESHES_PER_WINDOW = 10;
const DEFAULT_REFRESHES_PER_WINDOW = 120;

function bearerUserId(request: NextRequest): number {
  const header = request.headers.get('authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined
  const parts = token?.split('.') ?? []
  if (parts.length !== 3) return 0
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { userId?: unknown }
    return typeof payload.userId === 'number' && Number.isFinite(payload.userId) ? payload.userId : 0
  } catch {
    return 0
  }
}

async function relaxedRefreshLimitApplies(request: NextRequest): Promise<boolean> {
  try {
    const userId = bearerUserId(request)
    if (userId !== 0) return await isFeatureEnabled(HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG, userId)
    return (await featureFlagCandidateUserIds(HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG)) === null
  } catch {
    return false
  }
}

async function refreshesPerWindow(request: NextRequest): Promise<number> {
  if (!(await relaxedRefreshLimitApplies(request))) return LEGACY_REFRESHES_PER_WINDOW
  const configured = Number(process.env.MCP_REFRESH_RATE_LIMIT_PER_MINUTE);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_REFRESHES_PER_WINDOW;
}

function getClientIp(request: NextRequest): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    return xff.split(',')[0]?.trim() || 'unknown';
  }
  const realIp = request.headers.get('x-real-ip');
  if (realIp) {
    return realIp.trim();
  }
  return 'unknown';
}

async function checkTokenRefreshRateLimit(
  clientIp: string,
  ceiling: number
): Promise<{ limited: boolean; retryAfterSeconds: number }> {
  const redis = await getRedis();
  const key = `${RATE_KEY_PREFIX}${clientIp}`;
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, RATE_WINDOW_SEC);
  }
  if (count <= ceiling) {
    return { limited: false, retryAfterSeconds: 0 };
  }
  const remaining = await redis.ttl(key);
  return { limited: true, retryAfterSeconds: remaining > 0 ? Math.min(remaining, RATE_WINDOW_SEC) : 1 };
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const refreshLimit = await checkTokenRefreshRateLimit(getClientIp(request), await refreshesPerWindow(request));
    if (refreshLimit.limited) {
      return NextResponse.json(
        { error: 'Too many requests. Please try again in a moment.' },
        { status: 429, headers: { 'Retry-After': String(refreshLimit.retryAfterSeconds) } }
      );
    }

    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;

    return await handleMcpTokenRefresh(request);
  } catch (error) {
    console.error('Error refreshing MCP token:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }

  })(request)
}
