import { NextRequest, NextResponse } from "next/server";
import {
  getAccessibleAgentBoard,
  getAgentTeamIds,
  getBoardAgentMembers,
} from "@/utils/controllers/agents/boardMembers";
import type { AgentScopes } from "@/lib/mcp/agents/scopes";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { crossTeamAgentsEnabled } from "@/lib/agents/crossTeam";


export async function GET(request: NextRequest) {
  const userId = (await getSessionUser(request.headers))?.userId;
  if (!userId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  const projectIdNumber = Number(projectId);
  if (!Number.isInteger(projectIdNumber) || projectIdNumber < 1) {
    return NextResponse.json(
      { success: false, error: "Project ID is required" },
      { status: 400 }
    );
  }

  const [project, boardAgentRows, crossTeamEnabled] = await Promise.all([
    getAccessibleAgentBoard(projectIdNumber, userId),
    getBoardAgentMembers(projectIdNumber, userId),
    crossTeamAgentsEnabled(userId),
  ]);
  if (!project) {
    return NextResponse.json(
      { success: false, error: "Board not found" },
      { status: 404 }
    );
  }

  let teamIdByAgentId: Map<string, string> | null = crossTeamEnabled ? null : new Map<string, string>();
  let provenance: { id: string; crossTeamHomeTeamId: string | null; crossTeamAccessGranted: boolean }[] = [];
  if (!crossTeamEnabled && boardAgentRows.length > 0) {
    const agentIds = boardAgentRows.map((row) => row.agent.id);
    [teamIdByAgentId, provenance] = await Promise.all([
      getAgentTeamIds(agentIds),
      prisma.agent.findMany({
        where: { id: { in: agentIds } },
        select: { id: true, crossTeamHomeTeamId: true, crossTeamAccessGranted: true },
      }),
    ]);
  }
  for (const agent of provenance) {
    if (agent.crossTeamAccessGranted && agent.crossTeamHomeTeamId) teamIdByAgentId?.set(agent.id, agent.crossTeamHomeTeamId);
  }
  const agents = boardAgentRows
    .filter((row) => crossTeamEnabled
      ? row.status === "Accepted"
      : teamIdByAgentId?.get(row.agent.id) === project.teamId)
    .map((row) => {
      return {
        ...row.agent,
        userId: row.agent.userId,
        postsToImportant:
          (row.agent.permissions as AgentScopes | null)?.postsToImportant !== false,
      };
    });

  return NextResponse.json({ success: true, agents });
}
