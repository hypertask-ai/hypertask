import { resolveAgentTeamScope } from "@/lib/auth/agentTeamScope";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { agentTokenCredentialFields, createMcpToken } from "@/lib/mcp/auth";
import { REVOKED_AGENT_ROTATION_ERROR } from "@/lib/mcp/agents/lifecycle";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import type { AgentId, UserId } from "@/lib/ids";

export async function POST(request: NextRequest, props: { params: Promise<{ agentId: AgentId | string }> }) {
  const params = await props.params;
  const session = await getSessionUser(request.headers);
  const userId = session?.userId;
  if (!userId || session?.agentId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const [agent, user] = await Promise.all([
    prisma.agent.findFirst({
      where: {
        id: params.agentId,
        userId: userId,
        runtimeType: "EXTERNAL",
      },
      select: { id: true, revokedAt: true, runtimeGeneration: true, credentialTeamId: true, credentialTeamAccessBinding: true },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    }),
  ]);

  if (!agent) {
    return NextResponse.json(
      { success: false, error: "Agent not found" },
      { status: 404 }
    );
  }

  if (agent.revokedAt) {
    return NextResponse.json(
      { success: false, error: REVOKED_AGENT_ROTATION_ERROR },
      { status: 409 }
    );
  }
  if (!user) {
    return NextResponse.json(
      { success: false, error: "User not found" },
      { status: 404 }
    );
  }

  let teamScope
  try {
    teamScope = await resolveAgentTeamScope(userId, agent)
  } catch {
    return NextResponse.json({ success: false, error: "Agent team grant is no longer valid" }, { status: 403 })
  }
  const token = createMcpToken(userId as UserId, user.email, undefined, agent.id as AgentId, teamScope ?? undefined);

  const updated = await prisma.agent.updateMany({
    where: { id: agent.id, userId, runtimeType: "EXTERNAL", runtimeGeneration: agent.runtimeGeneration },
    data: {
      ...agentTokenCredentialFields(token),
      mcpTokenExpiresAt: null,
      runtimeGeneration: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    return NextResponse.json({ success: false, error: "Agent changed. Try generating the key again." }, { status: 409 });
  }

  return NextResponse.json({ success: true, token }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: NextRequest, props: { params: Promise<{ agentId: AgentId | string }> }) {
  const params = await props.params;
  const session = await getSessionUser(request.headers);
  const userId = session?.userId;
  if (!userId || session?.agentId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const updated = await prisma.agent.updateMany({
    where: { id: params.agentId, userId: userId, revokedAt: null },
    data: {
      ...agentTokenCredentialFields(null),
      mcpTokenExpiresAt: null,
      runtimeGeneration: { increment: 1 },
    },
  });

  if (updated.count === 0) {
    return NextResponse.json(
      { success: false, error: "Agent not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({ success: true });
}
