import { NextResponse } from "next/server";
import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getHyperUser } from "@/utils/controllers/users/getHyper";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const [, user] = await Promise.all([getSessionUser(request.headers), getHyperUser(true)]);
    if (!user) {
      return NextResponse.json({ message: "Unable to find HyperAI from DB" }, { status: 400 });
    }
    return NextResponse.json(user, { headers: { "Cache-Control": "private, max-age=300" } });
  } catch (error) {
    console.error("[users/getHyper] request failed");
    return NextResponse.json({ message: "Unable to find HyperAI from DB" }, { status: 400 });
  }
}

export {
  methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
