import { InviteStatus, LogType, Status, type Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_7769_AI_TEAM_SETTINGS_FLAG } from "@/lib/flags/definitions/htpr-7769-ai-team-settings";
import { getManagementKeyTeam, type ManagementKeyTeamGrant } from "@/lib/mcp/managementKeyTeamScope";
import setMemberRole from "@/utils/controllers/projects/setMemberRole";
import { leaveTeam } from "@/utils/controllers/teams/leave";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { readWhenEnabled, settledValue } from "./settledReads";
import type { SettingProposal, SettingsScope, SettingValue, TeamSettingChange, TeamSettingGrant } from "./catalog";

export const NO_LABEL = "No label";

type TeamOperation = { id: string; action: "apply" | "undo" };

export async function assertTeamSettingsEnabled(userId: UserId) {
  const enabled = await isFeatureEnabled(HTPR_7769_AI_TEAM_SETTINGS_FLAG, userId);
  if (!enabled) throw new Error("AI team changes are not available for this account.");
}

const boardAccessWhere = (userId: UserId): Prisma.ProjectWhereInput => ({
  status: { not: "Deleted" },
  OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null, status: "Accepted" } } }],
});

async function openTeam(userId: UserId, scope: SettingsScope, change: TeamSettingChange): Promise<ManagementKeyTeamGrant> {
  const readBoard = async () => scope.projectId
    ? prisma.project.findFirst({ where: { id: scope.projectId, status: { not: "Deleted" } }, select: { teamId: true } })
    : null;
  const [enabledResult, boardResult] = await Promise.allSettled([assertTeamSettingsEnabled(userId), readBoard()]);
  settledValue(enabledResult);
  const board = settledValue(boardResult);
  if (!board?.teamId) throw new Error("Open a team's board in Settings first.");
  if (change.teamId && change.teamId !== board.teamId) throw new Error("This chat can change only the team open in Settings. Switch teams there first.");
  const team = await getManagementKeyTeam(userId, board.teamId as TeamId);
  if (!team) throw new Error("You are not a member of the team open in Settings.");
  if (change.kind !== "team-label" && !team.isOwner) throw new Error("Only the team owner can change members or roles. Ask the team owner.");
  return team;
}

export async function issueTeamGrant(userId: UserId, scope: SettingsScope, change: TeamSettingChange, ttlSeconds: number): Promise<TeamSettingGrant> {
  const team = await openTeam(userId, scope, change);
  return { teamId: team.id as TeamId, accessBinding: team.accessBinding, expiresAt: Date.now() + ttlSeconds * 1000 };
}

async function teamBoard(userId: UserId, teamId: TeamId, projectId: ProjectId | undefined) {
  if (!projectId) throw new Error("Open a team's board in Settings first.");
  const board = await prisma.project.findFirst({
    where: { id: projectId, teamId, ...boardAccessWhere(userId) },
    select: { id: true, title: true, ownerId: true },
  });
  if (!board) throw new Error("Board not found on the team open in Settings.");
  return board;
}

export async function readTeamSettingsPage(userId: UserId, scope: SettingsScope) {
  const readBoard = async () => scope.projectId
    ? prisma.project.findFirst({ where: { id: scope.projectId, ...boardAccessWhere(userId) }, select: { teamId: true } })
    : null;
  const board = await readWhenEnabled(isFeatureEnabled(HTPR_7769_AI_TEAM_SETTINGS_FLAG, userId), readBoard, () => null);
  const team = board?.teamId ? await getManagementKeyTeam(userId, board.teamId as TeamId) : null;
  if (!team) return {};
  const [members, labels] = await Promise.all([
    prisma.member_Team.findMany({
      relationLoadStrategy: "join",
      where: { teamId: team.id, status: InviteStatus.Accepted },
      select: { userId: true, user: { select: { displayName: true, email: true } } },
    }),
    prisma.label.findMany({ where: { projectId: scope.projectId }, select: { id: true, value: true } }),
  ]);
  return { team: { id: team.id, title: team.title, isOwner: team.isOwner, members, boardLabels: labels } };
}

export async function readTeamSettingChange(userId: UserId, scope: SettingsScope, change: TeamSettingChange): Promise<{ label: string; value: SettingValue }> {
  const team = await openTeam(userId, scope, change);
  if (change.kind === "team-member") {
    if (change.targetUserId === userId) throw new Error("You cannot remove yourself here. Use Leave team in Settings.");
    const member = await prisma.member_Team.findFirst({
      relationLoadStrategy: "join",
      where: { teamId: team.id, userId: change.targetUserId, status: InviteStatus.Accepted },
      select: { user: { select: { displayName: true, email: true } } },
    });
    const who = member ? member.user.displayName || member.user.email : `Person ${change.targetUserId}`;
    return { label: `${who} — member of ${team.title || "this team"}`, value: member ? "Member" : "Removed" };
  }
  if (change.kind === "team-role") {
    const readMember = async () => scope.projectId && change.targetUserId !== userId
      ? prisma.member.findFirst({
        relationLoadStrategy: "join",
        where: { projectId: scope.projectId, userId: change.targetUserId, agentId: null, status: "Accepted" },
        select: { role: true, user: { select: { displayName: true, email: true } } },
      })
      : null;
    const [boardResult, memberResult] = await Promise.allSettled([teamBoard(userId, team.id as TeamId, scope.projectId as ProjectId | undefined), readMember()]);
    const board = settledValue(boardResult);
    if (board.ownerId !== userId) throw new Error("Only the board owner can change roles on this board.");
    if (change.targetUserId === userId || change.targetUserId === board.ownerId) throw new Error("You cannot change your own role or the board owner's role.");
    const member = settledValue(memberResult);
    if (!member) throw new Error("Accepted human board member not found on the team open in Settings.");
    return { label: `${member.user.displayName || member.user.email} — role on ${board.title || `board ${board.id}`}`, value: member.role };
  }
  if (change.labelId) {
    const label = await prisma.label.findFirst({
      relationLoadStrategy: "join",
      where: { id: change.labelId, projectId: scope.projectId, project: { teamId: team.id, ...boardAccessWhere(userId) } },
      select: { value: true, project: { select: { title: true } } },
    });
    if (!label) throw new Error("Label not found on the board open in Settings.");
    return { label: `Label name on ${label.project?.title || "this board"}`, value: label.value ?? "" };
  }
  const readExisting = async () => scope.projectId
    ? prisma.label.findFirst({ where: { projectId: scope.projectId, value: change.value }, select: { id: true } })
    : null;
  const [boardResult, existingResult] = await Promise.allSettled([teamBoard(userId, team.id as TeamId, scope.projectId as ProjectId | undefined), readExisting()]);
  const board = settledValue(boardResult);
  const existing = settledValue(existingResult);
  return { label: `New label on ${board.title || `board ${board.id}`}`, value: existing ? change.value : NO_LABEL };
}

function auditRow(proposal: SettingProposal, teamId: TeamId, operation: TeamOperation, from: SettingValue, to: SettingValue) {
  const log = JSON.stringify({ event: "ai_team_setting", action: operation.action, who: proposal.userId, what: proposal.label, kind: proposal.change.kind, from, to, teamId, proposalId: proposal.id });
  return { type: LogType.Team, status: Status.Normal, LoggedById: proposal.userId, log };
}

function receiptRow(proposal: SettingProposal, operation: TeamOperation) {
  return { id: operation.id, userId: proposal.userId, proposalId: proposal.id, action: operation.action };
}

function recordTeamOperation(tx: Prisma.TransactionClient, proposal: SettingProposal, teamId: TeamId, operation: TeamOperation, from: SettingValue, to: SettingValue) {
  return Promise.all([
    tx.aiSettingOperation.create({ data: receiptRow(proposal, operation), select: { id: true } }),
    tx.logs.create({ data: auditRow(proposal, teamId, operation, from, to), select: { id: true } }),
  ]);
}

export async function applyTeamSettingChange(proposal: SettingProposal & { change: TeamSettingChange }, scope: SettingsScope, undo: boolean, operation: TeamOperation) {
  const team = await openTeam(proposal.userId as UserId, scope, proposal.change);
  const grant = proposal.teamGrant;
  if (!grant || grant.teamId !== team.id || grant.accessBinding !== team.accessBinding || grant.expiresAt <= Date.now()) {
    throw new Error("Your access to this team changed or the approval expired. Ask for a fresh proposal.");
  }
  const from = undo ? proposal.after : proposal.before;
  const to = undo ? proposal.before : proposal.after;
  const change = proposal.change;
  if (change.kind === "team-member") {
    if (undo) throw new Error("A removed member cannot be restored here. Invite them again from Settings, Members.");
    const result = await leaveTeam(team.id, change.targetUserId, proposal.userId, async (tx) => recordTeamOperation(tx, proposal, team.id as TeamId, operation, from, to));
    if (result.status !== 200) throw new Error((result.json as { message?: string }).message ?? "Could not remove the team member.");
    return;
  }
  if (change.kind === "team-role") {
    const result = await setMemberRole(proposal.userId, scope.projectId!, change.targetUserId, to as "Admin" | "Member", from as "Admin" | "Member", receiptRow(proposal, operation), auditRow(proposal, team.id as TeamId, operation, from, to));
    if (result.status !== 200) throw new Error((result.json as { message?: string }).message ?? "Could not change member role.");
    void broadcastBoardChange(scope.projectId as ProjectId, { originUserId: proposal.userId as UserId });
    return;
  }
  const projectId = await prisma.$transaction(async (tx) => {
    const labelWhere = { id: change.labelId, projectId: scope.projectId, value: String(from), project: { teamId: team.id, ...boardAccessWhere(proposal.userId as UserId) } };
    const readBoardId = async () => (await teamBoard(proposal.userId as UserId, team.id as TeamId, scope.projectId as ProjectId | undefined)).id;
    const readTarget = async () => {
      if (from === NO_LABEL) return { label: null, boardId: await readBoardId() };
      const label = await tx.label.findFirst({ where: labelWhere, select: { id: true, projectId: true } });
      if (!label) throw new Error("This label changed since the preview. Ask for a fresh proposal.");
      return { label, boardId: label.projectId ?? await readBoardId() };
    };
    const readDuplicate = async (projectId: typeof scope.projectId) => to !== NO_LABEL && projectId
      ? tx.label.findFirst({ where: { projectId, value: String(to) }, select: { id: true } })
      : null;
    const [targetResult, duplicateResult] = await Promise.allSettled([readTarget(), readDuplicate(scope.projectId)]);
    const { label, boardId } = settledValue(targetResult);
    const duplicate = scope.projectId === boardId ? settledValue(duplicateResult) : await readDuplicate(boardId);
    if (duplicate) {
      throw new Error("A label with that name already exists on this board.");
    }
    if (!label) {
      await tx.label.create({ data: { projectId: boardId, value: String(to) }, select: { id: true } });
    } else if (to === NO_LABEL) {
      const removed = await tx.label.deleteMany({ where: { id: label.id, task: { none: {} }, aiClassifications: { none: {} } } });
      if (removed.count !== 1) throw new Error("This label is now on tickets. Remove it manually from the board.");
    } else {
      await tx.label.update({ where: { id: label.id }, data: { value: String(to) }, select: { id: true } });
    }
    await recordTeamOperation(tx, proposal, team.id as TeamId, operation, from, to);
    return boardId;
  });
  void broadcastBoardChange(projectId as ProjectId, { originUserId: proposal.userId as UserId });
}
