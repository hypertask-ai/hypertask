import { z } from "zod";
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";

import {
  saveAgentRuntimeSnapshot,
} from "@/lib/agents/runtimeState";
import {
  acceptAgentRuntimeHeartbeat,
  RuntimeHeartbeatError,
} from "@/lib/agents/runtimeHeartbeat";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const boardIdSchema = z.coerce.number().int().positive().max(2147483647);
const heartbeatSchema = z.record(z.string(), z.unknown()).superRefine((body, ctx) => {
  for (const field of ["queue", "processed_tickets", "source_sections"]) {
    if (!Array.isArray(body[field])) continue;
    for (const row of body[field]) {
      if (row && typeof row === "object" && "board_id" in row && !boardIdSchema.safeParse(row.board_id).success) {
        ctx.addIssue({ code: "custom", message: "Invalid JSON", path: [field] });
      }
    }
  }
});

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx?.agentId || !ctx.agentRuntimeGeneration) {
    return NextResponse.json(
      { success: false, error: "A managed agent token is required" },
      { status: 401 },
    );
  }

  const body = await request.json().catch(() => undefined);
  const parsed = heartbeatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: body === undefined || body === null || typeof body === "object" && !Array.isArray(body) ? "Invalid JSON" : "A positive runtime sequence is required" },
      { status: 400 },
    );
  }

  try {
    const snapshot = await acceptAgentRuntimeHeartbeat({
      agentId: ctx.agentId,
      userId: ctx.user.id,
      authenticatedGeneration: ctx.agentRuntimeGeneration,
      projectWhere: getProjectWhere(ctx.user.id, undefined, ctx.teamScope),
      body: parsed.data,
      db: prisma,
      save: saveAgentRuntimeSnapshot,
    });
    return NextResponse.json({
      success: true,
      heartbeat_at: snapshot.heartbeatAt,
    });
  } catch (error) {
    if (error instanceof RuntimeHeartbeatError) {
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          ...(error.resetSequence
            ? { reset_sequence: error.resetSequence }
            : {}),
        },
        { status: error.status },
      );
    }
    console.error("[Agent runtime] Heartbeat failed:", error);
    return NextResponse.json(
      { success: false, error: "Failed to record runtime heartbeat" },
      { status: 500 },
    );
  }

  })(request)
}
