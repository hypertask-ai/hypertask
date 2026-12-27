import { NextResponse } from "next/server";
import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import getScrollSetting from "@/utils/controllers/scrollSetting/getScrollSetting";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await getScrollSetting(session.userId));
  } catch (error) {
    console.error("[users/scrollSettings/getScrollSetting] request failed");
    return NextResponse.json({ message: JSON.stringify(error) }, { status: 400 });
  }
}

export {
  methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
