import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { encryptByokSecret, decryptByokSecret } from "@/lib/crypto/byokCipher";
import { maskByokSecret } from "@/lib/crypto/maskByokSecret";
import { isByokProviderKey, type TByokProviderKey } from "@/lib/aiProviders";
import { resolveOwnedAgent } from "@/lib/agents/ownedSlugs";
import { verifyCookieIdentity } from "@/lib/auth/cookieIdentity";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { SESSION_COOKIE } from "@/lib/auth/session";
import {
  deleteOwnedAgentProviderKey,
  upsertOwnedAgentProviderKey,
} from "@/lib/agents/visibility";
import type { AgentId } from "@/lib/ids";

const UNSUPPORTED_AGENT_PROVIDERS = new Set<string>(["custom", "baseten"]);

const providerKeyBodySchema = z.object({
  provider: z.string().min(1),
  apiKey: z.string(),
  enabled: z.boolean().optional(),
});

function isAgentProviderKey(value: unknown): value is TByokProviderKey {
  return isByokProviderKey(value) && !UNSUPPORTED_AGENT_PROVIDERS.has(value);
}

async function authenticatedUserId(request: NextRequest) {
  const [identity, sessionUser] = await Promise.all([
    verifyCookieIdentity(
      request.cookies.get("nookies_user")?.value,
      request.cookies.get(SESSION_COOKIE)?.value,
    ),
    getSessionUser(request.headers),
  ]);
  if (identity.status === "verified") return identity.id;
  if (identity.status === "forged") return null;
  return sessionUser?.userId ?? null;
}

async function requireOwnedAgent(request: NextRequest, ref: string) {
  const userId = await authenticatedUserId(request);
  if (!userId) return { error: "Unauthorized" as const, status: 401 };

  const resolved = await resolveOwnedAgent(userId, ref);
  if (!resolved) return { error: "Agent does not exist" as const, status: 404 };

  const agent = await prisma.agent.findFirst({
    where: { id: resolved.id, userId },
    select: { id: true },
  });
  if (!agent) return { error: "Agent does not exist" as const, status: 404 };

  return { agentId: agent.id, userId };
}

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  const params = await props.params;
  const access = await requireOwnedAgent(request, params.agentId);
  if ("error" in access) {
    return NextResponse.json(
      { success: false, error: access.error },
      { status: access.status },
    );
  }

  const rows = await prisma.agentByokApiKey.findMany({
    where: { agentId: access.agentId },
    select: { provider: true, enabled: true, ciphertext: true, updatedAt: true },
    orderBy: { provider: "asc" },
  });

  const keys = rows.map((row) => {
    let maskedKey: string | null = null;
    const ciphertext = row.ciphertext?.trim();
    if (ciphertext) {
      try {
        maskedKey = maskByokSecret(decryptByokSecret(ciphertext));
      } catch (error) {
        console.error("[agent provider-key] decrypt failed", { provider: row.provider, error });
      }
    }
    return {
      provider: row.provider,
      enabled: row.enabled,
      maskedKey,
      updatedAt: row.updatedAt,
    };
  });

  return NextResponse.json({ success: true, keys });
}

async function readJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    console.warn("[agent provider-key] invalid JSON body", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return null;
  }
}

export async function PUT(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  const params = await props.params;
  const access = await requireOwnedAgent(request, params.agentId);
  if ("error" in access) {
    return NextResponse.json(
      { success: false, error: access.error },
      { status: access.status },
    );
  }

  const body: unknown = await readJsonBody(request);
  if (body === null) {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body" },
      { status: 400 },
    );
  }

  const parsed = providerKeyBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error:
          parsed.error.issues[0]?.path[0] === "apiKey"
            ? "apiKey required"
            : "Unsupported provider",
      },
      { status: 400 },
    );
  }

  const { provider } = parsed.data;
  if (!isAgentProviderKey(provider)) {
    return NextResponse.json(
      { success: false, error: "Unsupported provider" },
      { status: 400 },
    );
  }

  const apiKey = parsed.data.apiKey.trim();
  if (!apiKey) {
    return NextResponse.json(
      { success: false, error: "apiKey required" },
      { status: 400 },
    );
  }

  const enabled = parsed.data.enabled ?? true;

  const result = await upsertOwnedAgentProviderKey({
    agentId: access.agentId,
    userId: access.userId,
    provider,
    ciphertext: encryptByokSecret(apiKey),
    enabled,
  });
  if (!result.ok) {
    return NextResponse.json(
      { success: false, error: result.error },
      { status: result.status },
    );
  }

  return NextResponse.json({
    success: true,
    provider,
    enabled,
    maskedKey: maskByokSecret(apiKey),
    visibility: result.visibility,
    visibilityChanged: result.visibilityChanged,
  });
}

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ agentId: AgentId | string }> },
) {
  const params = await props.params;
  const access = await requireOwnedAgent(request, params.agentId);
  if ("error" in access) {
    return NextResponse.json(
      { success: false, error: access.error },
      { status: access.status },
    );
  }

  const provider = request.nextUrl.searchParams.get("provider");
  if (!isAgentProviderKey(provider)) {
    return NextResponse.json(
      { success: false, error: "Unsupported provider" },
      { status: 400 },
    );
  }

  const result = await deleteOwnedAgentProviderKey({
    agentId: access.agentId,
    userId: access.userId,
    provider,
  });
  if (!result.ok) {
    return NextResponse.json(
      { success: false, error: result.error },
      { status: result.status },
    );
  }

  return NextResponse.json({
    success: true,
    provider,
    visibility: result.visibility,
    visibilityChanged: result.visibilityChanged,
  });
}
