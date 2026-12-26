import prisma from "@/lib/prisma";
import { getBoardAgentMembers } from "@/utils/controllers/agents/boardMembers";

export interface ProjectMemberItem {
  id: number;
  displayName: string;
  email: string;
}

export interface ProjectAgentItem {
  id: string;
  displayName: string;
  owner: {
    id: number;
    displayName: string;
    email: string;
  };
}

export type GetProjectMembersResult =
  | { members: (ProjectMemberItem | ProjectAgentItem)[]; error: null }
  | { members: null; error: { status: number; message: string } };

export async function getProjectMembers(
  projectId: number,
  excludeUserId: number | undefined,
  requestingUserId: number,
): Promise<GetProjectMembersResult> {
  const boardAgentRowsPromise = getBoardAgentMembers(projectId, requestingUserId);
  void boardAgentRowsPromise.catch((error) => {
    console.warn("[getProjectMembers] Board agent read failed:", error instanceof Error ? error.message : String(error));
  });
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      status: "Normal",
    },
    select: {
      owner: {
        select: {
          id: true,
          displayName: true,
          email: true,
        },
      },
      members: {
        where: { agentId: null },
        select: {
          user: {
            select: {
              id: true,
              displayName: true,
              email: true,
            },
          },
        },
      },
    },
    relationLoadStrategy: "join",
  });

  if (!project) {
    return {
      members: null,
      error: { status: 404, message: `Project with ID ${projectId} not found` },
    };
  }

  const ownerUser = project.owner;
  const memberUsers = project.members.map((m) => m.user);

  const allUsers = [
    ownerUser,
    ...memberUsers.filter((u) => u.id !== ownerUser.id),
  ];

  const members: (ProjectMemberItem | ProjectAgentItem)[] = allUsers
    .filter((u) => excludeUserId == null || u.id !== excludeUserId)
    .map((u) => ({
      id: u.id,
      displayName: u.displayName ?? "",
      email: u.email ?? "",
    }));

  const boardAgentRows = await boardAgentRowsPromise;
  for (const row of boardAgentRows) {
    members.push({
      id: row.agent.id,
      displayName: row.agent.displayName,
      owner: {
        id: row.user.id,
        displayName: row.user.displayName ?? "",
        email: row.user.email ?? "",
      },
    });
  }

  return { members, error: null };
}
