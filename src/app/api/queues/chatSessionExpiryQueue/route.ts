import { NextResponse } from "next/server";
import { z } from "zod";
import { withQstashSignatureAppRouter } from "@/lib/qstash";
import { invokeChatSessionExpiry } from "@/utils/controllers/ai-chat/invokeChatSessionExpiry";

export const runtime = "nodejs";

const expiryJobSchema = z.object({ sessionId: z.string() });

const handler = withQstashSignatureAppRouter(async (request) => {
  try {
    const job = expiryJobSchema.safeParse(await request.json());
    if (!job.success) return NextResponse.json({ ok: false }, { status: 500 });
    const result = await invokeChatSessionExpiry(job.data);
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    console.log("🚀 ~ chatSessionExpiryQueue ~ error:", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
});

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
