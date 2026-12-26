import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { hasSubscription } from '@/lib/subscription';

const subscriptionCheckBodySchema = z.object({
  teamId: z
    .union([z.string(), z.number()])
    .refine((value) => Boolean(value))
    .transform((value) => String(value).trim()),
});

export async function POST(request: NextRequest) {
  try {
    const parsed = subscriptionCheckBodySchema.safeParse(await request.json().catch((error: unknown) => {
      console.warn(
        '[subscription/check] Could not parse request body',
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }));

    if (!parsed.success) {
      return NextResponse.json({ error: 'Team ID is required' }, { status: 400 });
    }

    const subscriptionStatus = await hasSubscription(parsed.data.teamId);
    
    return NextResponse.json({ 
      success: true, 
      subscriptionStatus 
    });
  } catch (error) {
    console.error('❌ Subscription check failed:', error);
    return NextResponse.json({ 
      success: false, 
      error: 'Subscription check failed' 
    }, { status: 500 });
  }
}
