import { loadCurrentUser } from '@/lib/auth/currentUser';
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { isValidUser } from '@/utils/edgeHelpers';
import crypto from 'crypto';
import { getRedis } from '@/lib/redis';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn("[cli-generate-code] current user lookup failed", { errorName: error instanceof Error ? error.name : "unknown" });
      return null;
    });
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser((await cookies()).get('nookies_user')?.value);
    
    if (!isValid || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const code = crypto.randomBytes(32).toString('hex');
    
    const payload = JSON.stringify({
      userId: user.id,
      email: user.email
    });
    
    const redis = await getRedis();
    await redis.set(`cli_auth:${code}`, payload, 'EX', 120);
    
    return NextResponse.json({ code });
  } catch (error) {
    console.error('Error generating CLI code:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
