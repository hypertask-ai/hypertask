import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import getUserDrafts from "@/utils/controllers/drafts/getUserDrafts";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request.headers);
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

  try {
    return NextResponse.json(await getUserDrafts(session.userId));
  } catch (error) {
    console.error("[drafts/getUserDrafts] request failed");
    return NextResponse.json(error, { status: 500 });
  }
}

const methodNotAllowed = async () => NextResponse.json({ error: "Method not allowed" }, { status: 405 });

export { methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT, methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS };
