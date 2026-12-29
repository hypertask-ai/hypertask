import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { UserId } from "@/lib/ids";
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

const heartbeatBodySchema = z.looseObject({
  sequence: z.unknown().optional(),
  worker_id: z.unknown().optional(),
  runtime: z.unknown().optional(),
  model: z.unknown().optional(),
  scope_label: z.unknown().optional(),
  cadence_seconds: z.unknown().optional(),
  last_progress_at: z.unknown().optional(),
  queue: z.unknown().optional(),
  processed_tickets: z.unknown().optional(),
  source_sections: z.unknown().optional(),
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON" },
      { status: 400 },
    );
  }
  const parsed = heartbeatBodySchema.safeParse(rawBody);

  try {
    const snapshot = await acceptAgentRuntimeHeartbeat({
      agentId: ctx.agentId,
      userId: ctx.user.id as UserId,
      authenticatedGeneration: ctx.agentRuntimeGeneration,
      projectWhere: getProjectWhere(ctx.user.id, undefined, ctx.teamScope),
      body: parsed.success ? parsed.data : {},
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
