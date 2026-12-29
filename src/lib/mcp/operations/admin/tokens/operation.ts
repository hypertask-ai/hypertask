import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from "@/lib/mcp/idempotency/idempotentResponse";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import {
  checkMcpRateLimit,
  createUnauthorizedResponse,
  validateManagementOrSessionAuth,
  validateMcpAuth,
} from "@/lib/mcp/auth";
import {
  InvalidAccountMcpTokenError,
  mintAccountMcpToken,
  revokeAccountMcpToken,
} from "@/lib/mcp/accountTokens";
import type { UserId } from "@/lib/ids";
import { openWebhookSigningKey, sealWebhookSigningKey } from "@/lib/webhooks/signingKeyStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const mintTokenSchema = z
  .object({
    expires_in_days: z.number().int().min(1).max(365).default(30),
  })
  .strict();

const revokeTokenSchema = z
  .object({
    token: z.string().trim().min(1).max(8192).optional(),
    revoke_all: z.literal(true).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.token) !== Boolean(value.revoke_all), {
    message: "Provide exactly one of token or revoke_all=true",
  });

async function refuseAccountTokens(request: NextRequest) {
  if (request.headers.has("Authorization") && (await validateMcpAuth(request))) {
    return NextResponse.json(
      {
        success: false,
        error: "This login cannot create or revoke account tokens. Use an account MCP token or a management key with write access.",
        code: "forbidden",
        field: "authorization",
      },
      { status: 403 },
    );
  }
  return createUnauthorizedResponse();
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;

  const ctx = await validateManagementOrSessionAuth(request, "write");
  if (!ctx) return refuseAccountTokens(request);
  if (ctx.management?.teamId) {
    return NextResponse.json(
      {
        success: false,
        error: "Team-scoped keys cannot create account-wide tokens.",
      },
      { status: 403 },
    );
  }

  try {
    const input = mintTokenSchema.parse(await request.json());
    return await withIdempotentResponse(
      {
        request,
        operation: "create_account_token",
        ctx,
        projectId: null,
        requestBody: input,
        seal: (minted) => ({ ...minted, token: sealWebhookSigningKey(String(minted.token)) }),
        open: (minted) => ({ ...minted, token: openWebhookSigningKey(String(minted.token)) }),
      },
      async () => NextResponse.json(
        mintAccountMcpToken(ctx.user, input.expires_in_days),
        { status: 201 },
      ),
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { success: false, error: "Invalid request", issues: error.issues },
        { status: 400 },
      );
    }
    reportMcpOperationCrash(request, error);
    return NextResponse.json(
      { success: false, error: "Failed to mint token" },
      { status: 500 },
    );
  }

  })(request)
}

export async function DELETE(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;

  const ctx = await validateManagementOrSessionAuth(request, "write");
  if (!ctx) return refuseAccountTokens(request);
  if (ctx.management?.teamId) {
    return NextResponse.json(
      {
        success: false,
        error: "Team-scoped keys cannot revoke account-wide tokens.",
      },
      { status: 403 },
    );
  }

  try {
    const input = revokeTokenSchema.parse(await request.json());
    return NextResponse.json(
      await revokeAccountMcpToken(ctx.user.id as UserId, input),
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { success: false, error: "Invalid request", issues: error.issues },
        { status: 400 },
      );
    }
    if (error instanceof InvalidAccountMcpTokenError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 400 },
      );
    }
    reportMcpOperationCrash(request, error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke token" },
      { status: 500 },
    );
  }

  })(request)
}
