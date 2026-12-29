import { loadCurrentUser } from "@/lib/auth/currentUser";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { isValidUser } from "@/utils/edgeHelpers";
import prisma from "@/lib/prisma";
import type { UserId } from "@/lib/ids";

type ConnectionRow = {
  client_id: string;
  client_name: string | null;
  createdAt: Date;
  lastAuthorized: Date;
  owner_id: number | null;
  agent_id: string | null;
  agent_display_name: string | null;
};

type Connection = {
  client_id: string;
  client_name: string | null;
  createdAt: Date;
  lastAuthorized: Date;
  enabled: boolean;
  is_owner: boolean;
  connected_via_agent: boolean;
  agent_display_name: string | null;
};

async function listConnections(userId: UserId): Promise<Connection[]> {
  if (typeof prisma.$queryRaw === "function") {
    const rows = await prisma.$queryRaw<ConnectionRow[]>`
      SELECT
        latest."client_id" AS "client_id",
        latest."client_name" AS "client_name",
        latest."createdAt" AS "createdAt",
        latest."lastAuthorized" AS "lastAuthorized",
        latest."owner_id" AS "owner_id",
        latest."agent_id" AS "agent_id",
        latest."agent_display_name" AS "agent_display_name"
      FROM (
        SELECT DISTINCT ON (ac."client_id")
          ac."client_id" AS "client_id",
          oc."client_name" AS "client_name",
          oc."createdAt" AS "createdAt",
          ac."createdAt" AS "lastAuthorized",
          oc."owner_id" AS "owner_id",
          ac."agent_id" AS "agent_id",
          a."displayName" AS "agent_display_name"
        FROM "OAuthAuthorizationCode" ac
        JOIN "OAuthClient" oc ON oc."client_id" = ac."client_id"
        LEFT JOIN "Agent" a ON a."id" = ac."agent_id"
        WHERE ac."user_id" = ${userId} AND ac."used" = true
        ORDER BY ac."client_id", ac."createdAt" DESC
      ) latest
      ORDER BY latest."lastAuthorized" DESC
    `;
    return rows.map((row) => ({
      client_id: row.client_id,
      client_name: row.client_name,
      createdAt: row.createdAt,
      lastAuthorized: row.lastAuthorized,
      enabled: true,
      is_owner: row.owner_id === userId,
      connected_via_agent: Boolean(row.agent_id),
      agent_display_name: row.agent_display_name ?? null,
    }));
  }

  const authorizedCodes = await prisma.oAuthAuthorizationCode.findMany({
    where: {
      user_id: userId,
      used: true,
    },
    distinct: ["client_id"],
    relationLoadStrategy: "join",
    include: {
      client: true,
      agent: { select: { displayName: true } },
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  const clientMap = new Map<string, Connection>();

  for (const authCode of authorizedCodes) {
    const clientId = authCode.client_id;
    const client = authCode.client;
    const existing = clientMap.get(clientId);
    if (!existing || authCode.createdAt > existing.lastAuthorized) {
      clientMap.set(clientId, {
        client_id: clientId,
        client_name: client.client_name,
        createdAt: client.createdAt,
        lastAuthorized: authCode.createdAt,
        enabled: (client as { enabled?: boolean }).enabled ?? true,
        is_owner: client.owner_id === userId,
        connected_via_agent: Boolean(authCode.agent_id),
        agent_display_name: authCode.agent?.displayName ?? null,
      });
    }
  }

  return Array.from(clientMap.values());
}

export async function GET(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn("[connections/list] current user lookup failed", error instanceof Error ? error.name : "unknown");
      return null;
    });
    const userCookie = currentUser ? undefined : (await cookies()).get("nookies_user");
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser(userCookie?.value);

    if (!isValid || !user || !user.id) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const connections = await listConnections(user.id as UserId);

    return NextResponse.json({
      success: true,
      connections,
    });
  } catch (error) {
    console.error("Error listing connections:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
