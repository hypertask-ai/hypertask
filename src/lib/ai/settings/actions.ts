import prisma from "@/lib/prisma";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_7328_ROUNDED_THEME_FLAG } from "@/lib/flags/keys";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_9282_TEAM_SETTINGS_CHAT_FLAG } from "@/lib/flags/definitions/htpr-9282-team-settings-chat";
import { readThemeVisibility } from "@/lib/themeVisibilityServer";
import { availableThemeOptions, normalizeThemePreference } from "@/lib/themePreferences";
import setMemberRole from "@/utils/controllers/projects/setMemberRole";
import { notificationCategories, notificationCellValue, updateNotificationMatrix } from "@/utils/controllers/notifications/updateNotificationMatrix";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { assertSettingPage, isTeamSettingChange, type SettingChange, type SettingProposal, type SettingsScope, type SettingValue } from "./catalog";
import { applyTeamSettingChange, readTeamSettingChange, readTeamSettingsPage } from "./team";
import { applyTeamArea, readTeamArea, readTeamAreaPage } from "./teamAreas";

export class SettingChangeRejectedError extends Error {}

export async function readSettingsPage(userId: number, scope: SettingsScope) {
  if (scope.section === "appearance") {
    const [graphite2, rounded, visibility] = await Promise.all([
      isFeatureEnabled(HTPR_8054_GRAPHITE_2_FLAG, userId),
      isFeatureEnabled(HTPR_7328_ROUNDED_THEME_FLAG, userId),
      readThemeVisibility(userId),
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
    const project = await prisma.project.findFirst({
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
    });
    if (!project) throw new Error("Board not found or access denied.");
    return { board: project.title, ownerId: project.ownerId, canChangeRoles: project.ownerId === userId, members: project.members, ...(await readTeamSettingsPage(userId, scope)) };
  }
  const teamPage = await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId) ? await readTeamAreaPage(userId, scope) : null;
  if (teamPage) return teamPage;
  return { manualOnly: true };
}

export async function readSettingChange(userId: number, scope: SettingsScope, change: SettingChange, destination: SettingValue = change.value) {
  assertSettingPage(scope, change);
  if (isTeamSettingChange(change)) return readTeamSettingChange(userId, scope, change);
  if (change.kind === "theme") {
    const [graphite2, visibility] = await Promise.all([isFeatureEnabled(HTPR_8054_GRAPHITE_2_FLAG, userId), readThemeVisibility(userId)]);
    if (!visibility.restore && graphite2 && (["graphite", "dia", "rounded"].includes(String(destination)) || (destination === "system" && change.value === "system"))) {
      throw new Error("Theme is not available for your account.");
    }
    if (destination === "rounded" && !(await isFeatureEnabled(HTPR_7328_ROUNDED_THEME_FLAG, userId))) {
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
  if (change.kind === "team-area") {
    if (!(await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId))) throw new Error("These team settings are not available for your account.");
    return readTeamArea(userId, scope, change);
  }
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
  const current = await readSettingChange(proposal.userId, scope, proposal.change, next);
  if (current.value !== expected) throw new SettingChangeRejectedError("This setting changed since the preview. Ask for a fresh proposal.");
  const change = proposal.change;
  if (isTeamSettingChange(change)) {
    if (!operation) throw new Error("Team changes need a recorded operation.");
    await applyTeamSettingChange({ ...proposal, change }, scope, undo, operation);
    return {};
  }
  if (change.kind === "theme") {
    if (next === "rounded" && !(await isFeatureEnabled(HTPR_7328_ROUNDED_THEME_FLAG, proposal.userId))) throw new Error("Material theme is not available for your account.");
    return { theme: next as SettingsScope["theme"] };
  }
  const receipt = operation
    ? { id: operation.id, userId: proposal.userId, proposalId: proposal.id, action: operation.action }
    : undefined;
  if (change.kind === "notification") {
    await updateNotificationMatrix(proposal.userId, { category: change.category, channel: change.channel, expected: expected as boolean, value: next as boolean }, receipt);
    return {};
  }
  if (change.kind === "team-area") {
    if (!(await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, proposal.userId))) throw new Error("These team settings are not available for your account.");
    const snapshot = await applyTeamArea(proposal.userId, scope, change, expected as boolean, next as boolean, receipt, undo ? proposal.columnVisibilitySnapshot : undefined);
    if (snapshot) proposal.columnVisibilitySnapshot = snapshot;
    if (change.area === "column" && scope.projectId) void broadcastBoardChange(scope.projectId, { originUserId: proposal.userId });
    return {};
  }
  const result = await setMemberRole(proposal.userId, scope.projectId!, change.targetUserId, next as "Admin" | "Member", expected as "Admin" | "Member", receipt);
  if (result.status !== 200) {
    const message = (result.json as { message?: string }).message ?? "Could not change member role";
    throw result.status < 500 ? new SettingChangeRejectedError(message) : new Error(message);
  }
  void broadcastBoardChange(scope.projectId!, { originUserId: proposal.userId });
  return {};
}
