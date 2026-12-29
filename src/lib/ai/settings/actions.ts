import type { UserId, ProjectId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { readThemeVisibility } from "@/lib/themeVisibilityServer";
import { availableThemeOptions, normalizeThemePreference } from "@/lib/themePreferences";
import setMemberRole from "@/utils/controllers/projects/setMemberRole";
import { notificationCategories, notificationCellValue, updateNotificationMatrix } from "@/utils/controllers/notifications/updateNotificationMatrix";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { assertSettingPage, isTeamSettingChange, type SettingChange, type SettingProposal, type SettingsScope, type SettingValue } from "./catalog";
import { settledValue } from "./settledReads";
import { applyTeamSettingChange, readTeamSettingChange, readTeamSettingsPage } from "./team";
import { applyTeamArea, readTeamArea, readTeamAreaPage, readTeamAreaState } from "./teamAreas";

export class SettingChangeRejectedError extends Error {}

export async function readSettingsPage(userId: UserId | number, scope: SettingsScope) {
  if (scope.section === "appearance") {
    const [graphite2, rounded, visibility] = await Promise.all([
      Promise.resolve(false),
      Promise.resolve(false),
      readThemeVisibility(userId as UserId),
    ]);
    return { theme: normalizeThemePreference(scope.theme, true, visibility.restore || graphite2, visibility.restore) ?? "system", options: availableThemeOptions(rounded, graphite2, visibility) };
  }
  if (scope.section === "notifications") {
    const settings = await prisma.userSetting.findUnique({
      where: { userId },
      select: { notificationMatrix: true, notificationPreference: true, notification: true },
    });
    if (!settings) throw new Error("User settings not found");
    return {
      emailEnabled: settings.notification,
      matrix: Object.fromEntries(notificationCategories.map((category) => [category, {
        email: notificationCellValue(settings.notificationMatrix, settings.notificationPreference ?? "all", category, "email"),
        push: notificationCellValue(settings.notificationMatrix, settings.notificationPreference ?? "all", category, "push"),
      }])),
    };
  }
  if (scope.section === "members" || scope.section === "board-members") {
    if (!scope.projectId) throw new Error("Select a board first.");
    const [projectRead, teamRead] = await Promise.allSettled([
      prisma.project.findFirst({
        relationLoadStrategy: "join",
        where: {
          id: scope.projectId,
          status: { not: "Deleted" },
          OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null, status: "Accepted" } } }],
        },
        select: {
          title: true,
          ownerId: true,
          members: {
            where: { agentId: null, status: "Accepted" },
            select: { userId: true, role: true, user: { select: { displayName: true, email: true } } },
          },
        },
      }),
      readTeamSettingsPage(userId as UserId, scope),
    ]);
    const project = settledValue(projectRead);
    if (!project) throw new Error("Board not found or access denied.");
    return { board: project.title, ownerId: project.ownerId, canChangeRoles: project.ownerId === userId, members: project.members, ...settledValue(teamRead) };
  }
  const teamPage = await readTeamAreaPage(userId as UserId, scope);
  if (teamPage) return teamPage;
  return { manualOnly: true };
}

export async function readSettingChange(userId: UserId | number, scope: SettingsScope, change: SettingChange, destination: SettingValue = change.value) {
  assertSettingPage(scope, change);
  if (isTeamSettingChange(change)) return readTeamSettingChange(userId as UserId, scope, change);
  if (change.kind === "theme") {
    const [graphite2, visibility] = await Promise.all([Promise.resolve(false), readThemeVisibility(userId as UserId)]);
    if (!visibility.restore && graphite2 && (["graphite", "dia", "rounded"].includes(String(destination)) || (destination === "system" && change.value === "system"))) {
      throw new Error("Theme is not available for your account.");
    }
    if (destination === "rounded") {
      throw new Error("Material theme is not available for your account.");
    }
    if (destination === "graphite-2" && !graphite2) {
      throw new Error("Graphite 2 theme is not available for your account.");
    }
    if (visibility.restore && !availableThemeOptions(true, graphite2, visibility).some(option => option.value === destination)) {
      throw new Error("Theme is not available for your account.");
    }
    return { label: "Theme", value: normalizeThemePreference(scope.theme, true, visibility.restore || graphite2, visibility.restore) ?? "system" };
  }
  if (change.kind === "notification") {
    const settings = await prisma.userSetting.findUnique({
      where: { userId },
      select: { notificationMatrix: true, notificationPreference: true },
    });
    if (!settings) throw new Error("User settings not found");
    return {
      label: `${change.channel === "email" ? "Email" : "Push"} notifications for ${change.category === "moves" ? "task updates" : change.category === "dueDates" ? "due dates" : change.category}`,
      value: notificationCellValue(settings.notificationMatrix, settings.notificationPreference ?? "all", change.category, change.channel),
    };
  }
  if (change.kind === "team-area") return readTeamArea(userId as UserId, scope, change);
  const page = await readSettingsPage(userId, scope);
  if (!("canChangeRoles" in page) || !page.canChangeRoles) throw new Error("Only the board owner can change member roles. Open Board settings, Members.");
  if (change.targetUserId === userId || change.targetUserId === page.ownerId) throw new Error("You cannot change your own role or the board owner's role.");
  const member = page.members.find((entry) => entry.userId === change.targetUserId);
  if (!member) throw new Error("Accepted human board member not found.");
  return { label: `${member.user.displayName || member.user.email} — role on ${page.board || `board ${scope.projectId}`}`, value: member.role };
}

export type SettingOperation = { id: string; action: "apply" | "undo" };

export async function applySettingChange(proposal: SettingProposal, undo: boolean, currentTheme?: SettingsScope["theme"], operation?: SettingOperation): Promise<{ theme?: SettingsScope["theme"] }> {
  const scope = { ...proposal.scope, ...(currentTheme ? { theme: currentTheme } : {}) };
  const expected = undo ? proposal.after : proposal.before;
  const next = undo ? proposal.before : proposal.after;
  const change = proposal.change;
  const receipt = operation
    ? { id: operation.id, userId: proposal.userId as UserId, proposalId: proposal.id, action: operation.action }
    : undefined;
  if (change.kind === "team-area") {
    assertSettingPage(scope, change);
    const current = await readTeamAreaState(proposal.userId as UserId, scope, change);
    if (current.value !== expected) throw new SettingChangeRejectedError("This setting changed since the preview. Ask for a fresh proposal.");
    const snapshot = await applyTeamArea(proposal.userId as UserId, scope, change, expected as boolean, next as boolean, receipt, undo ? proposal.columnVisibilitySnapshot : undefined, current);
    if (snapshot) proposal.columnVisibilitySnapshot = snapshot;
    if (change.area === "column" && scope.projectId) void broadcastBoardChange(scope.projectId as ProjectId, { originUserId: proposal.userId as UserId });
    return {};
  }
  const current = await readSettingChange(proposal.userId, scope, change, next);
  if (current.value !== expected) throw new SettingChangeRejectedError("This setting changed since the preview. Ask for a fresh proposal.");
  if (isTeamSettingChange(change)) {
    if (!operation) throw new Error("Team changes need a recorded operation.");
    await applyTeamSettingChange({ ...proposal, change }, scope, undo, operation);
    return {};
  }
  if (change.kind === "theme") {
    if (next === "rounded") throw new Error("Material theme is not available for your account.");
    return { theme: next as SettingsScope["theme"] };
  }
  if (change.kind === "notification") {
    await updateNotificationMatrix(proposal.userId, { category: change.category, channel: change.channel, expected: expected as boolean, value: next as boolean }, receipt);
    return {};
  }
  const result = await setMemberRole(proposal.userId, scope.projectId!, change.targetUserId, next as "Admin" | "Member", expected as "Admin" | "Member", receipt);
  if (result.status !== 200) {
    const message = (result.json as { message?: string }).message ?? "Could not change member role";
    throw result.status < 500 ? new SettingChangeRejectedError(message) : new Error(message);
  }
  void broadcastBoardChange(scope.projectId as ProjectId, { originUserId: proposal.userId as UserId });
  return {};
}
