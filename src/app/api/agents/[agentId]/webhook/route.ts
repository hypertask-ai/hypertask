import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import {
  AgentWebhookInputError,
  manageAgentWebhook,
  upsertAgentWebhook,
} from "@/lib/agentWebhooks/management";
import type { UserId, AgentId } from "@/lib/ids";

const webhookConfigSchema = z.looseObject({
  projectId: z.coerce
    .number()
    .int()
    .min(1)
    .max(2147483647)
    .nullable()
    .optional(),
});

const webhookActionSchema = z.object({
  action: z.enum(["test", "replay"]).optional(),
  deliveryId: z.string().optional(),
});

async function currentUserId(request: NextRequest): Promise<UserId | number | null> {
  const session = await getSessionUser(request.headers);
  return session?.userId ?? null;
}

function hasTrustedMutationOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function inputError(error: unknown) {
  if (error instanceof AgentWebhookInputError) {
    return NextResponse.json(
      { success: false, error: error.message, field: error.field },
      { status: error.status },
    );
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json(
      { success: false, error: "Request body must be valid JSON" },
      { status: 400 },
    );
  }
  console.error("[agent-webhook] management error", error);
  return NextResponse.json(
    { success: false, error: "Internal server error" },
    { status: 500 },
  );
}

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  try {
    const session = await getSessionUser(request.headers);
    const userId = session?.userId as UserId | undefined;
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }
    const { agentId } = await props.params as { agentId: AgentId };
    return NextResponse.json(
      await manageAgentWebhook({ userId, agentId, action: "get" }),
    );
  } catch (error) {
    return inputError(error);
  }
}

export async function PUT(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  try {
    const session = await getSessionUser(request.headers);
    const userId = session?.userId as UserId | undefined;
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }
    if (session?.source !== "cli-bearer" && !hasTrustedMutationOrigin(request)) {
      return NextResponse.json(
        { success: false, error: "Invalid request origin" },
        { status: 403 },
      );
    }
    const body: unknown = await readJsonBody(request);
    if (body === null) {
      throw new AgentWebhookInputError("Request body must be valid JSON");
    }
    const parsed = webhookConfigSchema.safeParse(body);
    if (!parsed.success) {
      throw new AgentWebhookInputError("Request body must be a JSON object");
    }
    const { agentId } = await props.params as { agentId: AgentId };
    const result = await upsertAgentWebhook({
      userId,
      agentId,
      body: parsed.data,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return inputError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  try {
    const session = await getSessionUser(request.headers);
    const userId = session?.userId as UserId | undefined;
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }
    if (session?.source !== "cli-bearer" && !hasTrustedMutationOrigin(request)) {
      return NextResponse.json(
        { success: false, error: "Invalid request origin" },
        { status: 403 },
      );
    }
    const { agentId } = await props.params as { agentId: AgentId };
    return NextResponse.json(
      await manageAgentWebhook({ userId, agentId, action: "delete" }),
    );
  } catch (error) {
    return inputError(error);
  }
}

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  try {
    const session = await getSessionUser(request.headers);
    const userId = session?.userId as UserId | undefined;
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }
    if (session?.source !== "cli-bearer" && !hasTrustedMutationOrigin(request)) {
      return NextResponse.json(
        { success: false, error: "Invalid request origin" },
        { status: 403 },
      );
    }
    const { agentId } = await props.params as { agentId: AgentId };
    const body: unknown = await readJsonBody(request);
    if (body === null) {
      throw new AgentWebhookInputError("Request body must be valid JSON");
    }
    const parsed = webhookActionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AgentWebhookInputError(
        "action must be test or replay",
        "action",
      );
    }
    const result = await manageAgentWebhook({
      userId,
      agentId,
      action: parsed.data.action ?? "replay",
      deliveryId: parsed.data.deliveryId,
    });
    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    return inputError(error);
  }
}

async function readJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    console.warn("[agent-webhook] invalid JSON body", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return null;
  }
}
