import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

const resetAuthBodySchema = z.object({
    password: z.string(),
});

export async function POST(request: NextRequest) {
    const parsed = resetAuthBodySchema.safeParse(await request.json().catch(() => null));
    const adminPassword = process.env.ADMIN_USER_RESET_PW;

    if (!adminPassword || !parsed.success || parsed.data.password !== adminPassword) {
        return NextResponse.json({ ok: false }, { status: 401 });
    }

    return NextResponse.json({ ok: true });
}
