import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isOwnerOrQaUserId } from "@/lib/flags";
import type { McpClientEvalReport } from "@/lib/mcpClientEval/types";
import latest from "@/lib/mcpClientEval/latest.json";

export const runtime = "nodejs";

const MCP_CLIENT_EVAL_REPORT_URL =
  process.env.MCP_CLIENT_EVAL_REPORT_URL ||
  "https://raw.githubusercontent.com/hypertask-ai/hypertask/eval-reports/latest.json";

const REPORT_CACHE_TTL_MS = 300_000;

const publishedReportSchema = z.looseObject({});

let reportCache: { report: McpClientEvalReport; expiresAt: number } | null = null;
let reportInFlight: Promise<McpClientEvalReport> | null = null;

async function fetchPublishedReport(): Promise<McpClientEvalReport> {
  try {
    const response = await fetch(MCP_CLIENT_EVAL_REPORT_URL, {
      cache: "no-store",
    });
    if (response.ok) {
      const payload: unknown = await response.json();
      if (publishedReportSchema.safeParse(payload).success) {
        const report = payload as McpClientEvalReport;
        reportCache = { report, expiresAt: Date.now() + REPORT_CACHE_TTL_MS };
        return report;
      }
      console.warn("[mcp-client-eval] published report is not an object, serving bundled report");
    }
  } catch (error) {
    console.warn(
      "[mcp-client-eval] published report fetch failed, serving bundled report",
      error instanceof Error ? error.message : String(error),
    );
  }
  return latest as McpClientEvalReport;
}

async function loadPublishedReport(): Promise<McpClientEvalReport> {
  if (reportCache && reportCache.expiresAt > Date.now()) {
    return reportCache.report;
  }
  if (reportInFlight) {
    return reportInFlight;
  }
  const promise = fetchPublishedReport().finally(() => {
    if (reportInFlight === promise) {
      reportInFlight = null;
    }
  });
  reportInFlight = promise;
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
