import type { TeamId, UserId } from "@/lib/ids";
import type { IProject } from "@/models/model";

export const canManageBoardLifecycle = (project: IProject, userId: UserId) =>
  String(project.ownerId) === String(userId) ||
  (project.members ?? []).some(
    (member) =>
      member.userId === userId &&
      member.status === "Accepted" &&
      member.role === "Admin" &&
      !member.agentId,
  );

export const canLeaveBoard = (project: IProject, userId: UserId) =>
  project.ownerId !== null &&
  project.ownerId !== undefined &&
  String(project.ownerId) !== "" &&
  String(project.ownerId) !== String(userId);

export const archivedProjectsForTeam = (
  projects: IProject[],
  teamId: TeamId | null,
  ownerId: UserId | null,
) => {
  if (!teamId || !ownerId) return [];

  return projects
    .filter(
      (project) =>
        String(project.teamId) === String(teamId) &&
        String(project.ownerId) === String(ownerId),
    )
    .sort((left, right) =>
      (left.title ?? left.name ?? "").localeCompare(
        right.title ?? right.name ?? "",
      ),
    );
};
