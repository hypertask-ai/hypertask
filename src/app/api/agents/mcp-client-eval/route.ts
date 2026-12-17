import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isOwnerOrQaUserId } from "@/lib/flags";
import type { McpClientEvalReport } from "@/lib/mcpClientEval/types";
import latest from "@/lib/mcpClientEval/latest.json";

export const runtime = "nodejs";

const MCP_CLIENT_EVAL_REPORT_URL =
  process.env.MCP_CLIENT_EVAL_REPORT_URL ||
  "https://raw.githubusercontent.com/hypertask-ai/hypertask/eval-reports/latest.json";

const REPORT_CACHE_TTL_MS = 300_000;

let reportCache: { url: string; report: McpClientEvalReport; expiresAt: number } | null = null;
let reportInFlight: { url: string; promise: Promise<McpClientEvalReport> } | null = null;

async function fetchPublishedReport(url: string): Promise<McpClientEvalReport> {
  try {
    const response = await fetch(url, {
      cache: "no-store",
    });
    if (response.ok) {
      const report = (await response.json()) as McpClientEvalReport;
      reportCache = { url, report, expiresAt: Date.now() + REPORT_CACHE_TTL_MS };
      return report;
    }
  } catch {
  }
  return latest as McpClientEvalReport;
}

async function loadPublishedReport(): Promise<McpClientEvalReport> {
  const url = process.env.MCP_CLIENT_EVAL_REPORT_URL || MCP_CLIENT_EVAL_REPORT_URL;
  if (reportCache && reportCache.url === url && reportCache.expiresAt > Date.now()) {
    return reportCache.report;
  }
  if (reportInFlight && reportInFlight.url === url) {
    return reportInFlight.promise;
  }
  const promise = fetchPublishedReport(url).finally(() => {
    if (reportInFlight?.promise === promise) {
      reportInFlight = null;
    }
  });
  reportInFlight = { url, promise };
  return promise;
}

export async function GET(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session?.userId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  if (!(await isOwnerOrQaUserId(session.userId))) {
    return NextResponse.json(
      { success: false, error: "Not found" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    success: true,
    report: await loadPublishedReport(),
  });
}
