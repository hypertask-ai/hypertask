import { NextResponse } from "next/server";

export async function methodNotAllowed(): Promise<NextResponse> {
  return NextResponse.json({ message: "Method not allowed" }, { status: 405 });
}
