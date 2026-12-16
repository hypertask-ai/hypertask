import { NextResponse } from "next/server";
import { GETTING_STARTED_MARKDOWN } from "@/lib/onboarding/gettingStartedMarkdown";

export async function GET() {
  return new NextResponse(GETTING_STARTED_MARKDOWN, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
    },
  });
}
