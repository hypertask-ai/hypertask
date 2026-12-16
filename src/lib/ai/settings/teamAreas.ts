import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9282_TEAM_SETTINGS_CHAT_FLAG } from "@/lib/flags/definitions/htpr-9282-team-settings-chat";
import { AI_PROVIDERS, isAiProviderKey, isByokProviderKey, resolveTeamProviderEnabled } from "@/lib/aiProviders";
import { applyColumnVisibility, isColumnVisibleInView } from "@/utils/controllers/section/viewColumnVisibility";
import type { ColumnVisibilitySnapshot, SettingChange, SettingsScope } from "./catalog";
type TeamChange = Extract<SettingChange, { kind: "team-area" }>;
type Receipt = { id: string; userId: number; proposalId: string; action: string };
type Tx = Prisma.TransactionClient;
type ColumnStore = Pick<Tx, "project" | "section" | "view">;
type ViewColumnEntry = { id?: number; sectionId?: number; section_title?: string; title?: string; ranking?: string; visibility?: boolean };
type ApplicableView = { id: string; board_columns_view: Prisma.JsonValue | null };
const denied = "Board not found or access denied.";
const ownerOnly = "Only the team owner can change this setting.";
const stale = "This setting changed since the preview. Ask for a fresh proposal.";
const unavailable = "These team settings are not available for your account.";
const listed = new Set(["board-general", "ai-models", "apiKeys", "skills", "webhooks", "management-keys"]);
async function allowed(userId: number) {
  if (!(await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId))) throw new Error(unavailable);
}
function teamWebhookWhere(teamId: string): Prisma.WebhookSubscriptionWhereInput {
  return { OR: [{ teamId, projectId: null }, { project: { teamId } }] };
}
function viewColumnEntries(value: unknown): ViewColumnEntry[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((entry): entry is ViewColumnEntry => typeof entry === "object" && entry !== null);
}
function columnVisibleIn(columns: unknown, sectionId: number, fallback: boolean) {
  const entries = viewColumnEntries(columns);
  return entries && entries.length > 0 ? isColumnVisibleInView(entries, sectionId) : fallback;
}
async function applicableView(store: ColumnStore, userId: number, projectId: number): Promise<ApplicableView | null> {
  const project = await store.project.findFirst({
    where: { id: projectId },
    select: {
      project_view: {
        select: {
          default_view: { select: { id: true, board_columns_view: true } },
          user_project_views: {
            where: { userId },
            select: {
              appliedView: { select: { id: true, board_columns_view: true } },
              unsavedView: { select: { id: true, board_columns_view: true } },
            },
          },
        },
      },
    },
  });
  const personal = project?.project_view?.user_project_views?.[0];
  return personal?.unsavedView ?? personal?.appliedView ?? project?.project_view?.default_view ?? null;
}
async function boardColumnEntries(store: ColumnStore, projectId: number): Promise<ViewColumnEntry[]> {
  const sections = await store.section.findMany({
    where: { projectId, deleted: false },
    select: { id: true, section_title: true, ranking: true, visibility: true },
    orderBy: [{ ranking: "asc" }, { id: "asc" }],
  });
  return sections.map((section) => ({ id: section.id, section_title: section.section_title, title: section.section_title, ranking: section.ranking, visibility: section.visibility }));
}
async function writeSectionVisibility(tx: Tx, sectionId: number, projectId: number, visible: boolean) {
  const updated = await tx.section.updateMany({ where: { id: sectionId, projectId, deleted: false }, data: { visibility: visible } });
  if (updated.count !== 1) throw new Error(stale);
}
async function applyColumnChange(userId: number, projectId: number, sectionId: number, expected: boolean, next: boolean, operation?: Receipt, restore?: ColumnVisibilitySnapshot): Promise<ColumnVisibilitySnapshot | undefined> {
  return commit(async (tx) => {
    const section = await tx.section.findFirst({ where: { id: sectionId, projectId, deleted: false }, select: { id: true, section_title: true, ranking: true, visibility: true } });
    if (!section) throw new Error("Column not found.");
    const view = await applicableView(tx, userId, projectId);
    if (columnVisibleIn(view?.board_columns_view, section.id, section.visibility) !== expected) throw new Error(stale);
    if (restore) {
      if (restore.viewId) {
        const restored = await tx.view.updateMany({
          where: { id: restore.viewId },
          data: { board_columns_view: restore.boardColumnsView === null ? Prisma.JsonNull : restore.boardColumnsView as Prisma.InputJsonValue },
        });
        if (restored.count !== 1) throw new Error(stale);
      }
      await writeSectionVisibility(tx, sectionId, projectId, restore.sectionVisibility);
      return undefined;
    }
    const priorViewColumns = view?.board_columns_view ?? null;
    const priorSectionVisibility = section.visibility;
    if (view) {
      const columns = viewColumnEntries(view.board_columns_view);
      const currentColumns = columns && columns.length > 0 ? columns : await boardColumnEntries(tx, projectId);
      const updated = applyColumnVisibility(currentColumns, section, next);
      const written = await tx.view.updateMany({ where: { id: view.id }, data: { board_columns_view: updated as unknown as Prisma.InputJsonValue } });
      if (written.count !== 1) throw new Error(stale);
    }
    await writeSectionVisibility(tx, sectionId, projectId, next);
    return { viewId: view?.id ?? null, boardColumnsView: priorViewColumns, sectionVisibility: priorSectionVisibility };
  }, operation);
}
async function board(userId: number, projectId: number) {
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      status: { not: "Deleted" },
      OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null, status: "Accepted" } } }],
    },
    select: { id: true, team: { select: { id: true, aiProviderSettings: true, googleAccount: { select: { userId: true } } } } },
  });
  const team = project?.team;
  if (!project || !team) throw new Error(denied);
  return { id: project.id, team };
}
async function owned(userId: number, projectId: number) {
  const project = await board(userId, projectId);
  if (project.team.googleAccount.userId !== userId) throw new Error(ownerOnly);
  return project;
}
function numericId(target: string) {
  if (!/^[1-9]\d*$/.test(target)) throw new Error("Choose a listed item.");
  const id = Number(target);
  if (!Number.isSafeInteger(id)) throw new Error("Choose a listed item.");
  return id;
}
function providerSettings(settings: unknown, provider: string, enabled: boolean) {
  const current = settings && typeof settings === "object" && !Array.isArray(settings) ? { ...(settings as Record<string, unknown>) } : {};
  const bag = current.providers;
  if (bag && typeof bag === "object" && !Array.isArray(bag)) return { ...current, providers: { ...(bag as Record<string, unknown>), [provider]: enabled } };
  return { ...current, [provider]: enabled };
}
async function commit<T>(write: (tx: Tx) => Promise<T>, operation?: Receipt) {
  return prisma.$transaction(async (tx) => {
    const result = await write(tx);
    if (operation) await tx.aiSettingOperation.create({ data: operation });
    return result;
  });
}
async function one(write: (tx: Tx) => Promise<{ count: number }>, operation?: Receipt) {
  await commit(async (tx) => { if ((await write(tx)).count !== 1) throw new Error(stale); return true; }, operation);
}
export async function readTeamAreaPage(userId: number, scope: SettingsScope) {
  if (!listed.has(scope.section) || !(await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId)) || !scope.projectId) return null;
  if (scope.section === "skills") return { skills: await prisma.aI_Skill.findMany({ where: { userId, projectId: null }, select: { id: true, name: true, enabled: true }, orderBy: { id: "asc" } }) };
  const project = await board(userId, scope.projectId);
  if (scope.section === "board-general") {
    const [columns, view] = await Promise.all([
      prisma.section.findMany({ where: { projectId: project.id, deleted: false }, select: { id: true, section_title: true, visibility: true }, orderBy: { id: "asc" } }),
      applicableView(prisma, userId, project.id),
    ]);
    return { columns: columns.map((column) => ({ id: column.id, title: column.section_title, visible: columnVisibleIn(view?.board_columns_view, column.id, column.visibility) })) };
  }
  if (project.team.googleAccount.userId !== userId) return { ownerOnly: true };
  const teamId = project.team.id;
  if (scope.section === "ai-models") return { providers: AI_PROVIDERS.map((provider) => ({ key: provider.key, enabled: resolveTeamProviderEnabled(project.team.aiProviderSettings, provider.key) })) };
  if (scope.section === "apiKeys") return { keys: await prisma.teamByokApiKey.findMany({ where: { teamId }, select: { provider: true, enabled: true }, orderBy: { provider: "asc" } }) };
  if (scope.section === "webhooks") return { webhooks: await prisma.webhookSubscription.findMany({ where: teamWebhookWhere(teamId), select: { id: true, active: true }, orderBy: { id: "asc" } }) };
  return { keys: await prisma.betterAuthApiKey.findMany({ where: { teamId }, select: { id: true, name: true, enabled: true }, orderBy: { id: "asc" } }) };
}
export async function readTeamArea(userId: number, scope: SettingsScope, change: TeamChange) {
  await allowed(userId);
  if (change.area === "notification-default") {
    if (change.target !== "email") throw new Error("Choose the email notification switch.");
    const settings = await prisma.userSetting.findUnique({ where: { userId }, select: { notification: true } });
    if (!settings) throw new Error("User settings not found");
    return { label: "Email notifications", value: settings.notification };
  }
  if (!scope.projectId) throw new Error("Select a board first.");
  if (change.area === "column") {
    const sectionId = numericId(change.target);
    const projectId = (await board(userId, scope.projectId)).id;
    const [column, view] = await Promise.all([
      prisma.section.findFirst({ where: { id: sectionId, projectId, deleted: false }, select: { id: true, section_title: true, visibility: true } }),
      applicableView(prisma, userId, projectId),
    ]);
    if (!column) throw new Error("Column not found.");
    return { label: `${column.section_title} column visible`, value: columnVisibleIn(view?.board_columns_view, column.id, column.visibility) };
  }
  if (change.area === "skill") {
    const skill = await prisma.aI_Skill.findFirst({ where: { id: numericId(change.target), userId, projectId: null }, select: { name: true, enabled: true } });
    if (!skill) throw new Error("Skill not found or access denied.");
    return { label: `${skill.name} skill`, value: skill.enabled };
  }
  const project = await owned(userId, scope.projectId);
  const teamId = project.team.id;
  if (change.area === "ai-model") {
    if (!isAiProviderKey(change.target)) throw new Error("Unknown AI provider.");
    return { label: `${AI_PROVIDERS.find((provider) => provider.key === change.target)?.label ?? change.target} models`, value: resolveTeamProviderEnabled(project.team.aiProviderSettings, change.target) };
  }
  if (change.area === "ai-key") {
    if (!isByokProviderKey(change.target)) throw new Error("Unknown AI key.");
    const key = await prisma.teamByokApiKey.findFirst({ where: { teamId, provider: change.target }, select: { enabled: true, provider: true } });
    if (!key) throw new Error("Add the key on the Bring your own key page first.");
    return { label: `${key.provider} key enabled`, value: key.enabled };
  }
  if (change.area === "integration") {
    const hook = await prisma.webhookSubscription.findFirst({ where: { id: change.target, ...teamWebhookWhere(teamId) }, select: { active: true } });
    if (!hook) throw new Error("Webhook not found.");
    return { label: "Webhook active", value: hook.active };
  }
  const token = await prisma.betterAuthApiKey.findFirst({ where: { id: numericId(change.target), teamId }, select: { name: true, enabled: true } });
  if (!token) throw new Error("Management key not found.");
  return { label: `${token.name || "Management key"} enabled`, value: token.enabled };
}

export async function applyTeamArea(userId: number, scope: SettingsScope, change: TeamChange, expected: boolean, next: boolean, operation?: Receipt, restore?: ColumnVisibilitySnapshot): Promise<ColumnVisibilitySnapshot | undefined> {
  if ((await readTeamArea(userId, scope, change)).value !== expected) throw new Error(stale);
  if (change.area === "notification-default") {
    await one((tx) => tx.userSetting.updateMany({ where: { userId, notification: expected }, data: { notification: next } }), operation);
    return undefined;
  }
  const projectId = scope.projectId;
  if (!projectId) throw new Error("Select a board first.");
  if (change.area === "column") return applyColumnChange(userId, projectId, numericId(change.target), expected, next, operation, restore);
  if (change.area === "skill") {
    await one((tx) => tx.aI_Skill.updateMany({ where: { id: numericId(change.target), userId, projectId: null, enabled: expected }, data: { enabled: next } }), operation);
    return undefined;
  }
  const teamId = (await owned(userId, projectId)).team.id;
  if (change.area === "ai-model") {
    if (!isAiProviderKey(change.target)) throw new Error("Unknown AI provider.");
    const provider = change.target;
    await commit(async (tx) => {
      const team = await tx.team.findUnique({ where: { id: teamId }, select: { aiProviderSettings: true } });
      if (resolveTeamProviderEnabled(team?.aiProviderSettings, provider) !== expected) throw new Error(stale);
      const stored = providerSettings(team?.aiProviderSettings, provider, next);
      if (resolveTeamProviderEnabled(stored, provider) !== next) throw new Error("Turn off GDPR safe mode before enabling this provider.");
      await tx.team.update({ where: { id: teamId }, data: { aiProviderSettings: stored as Prisma.InputJsonValue } });
    }, operation);
    return undefined;
  }
  if (change.area === "ai-key") {
    await one((tx) => tx.teamByokApiKey.updateMany({ where: { teamId, provider: change.target, enabled: expected }, data: { enabled: next } }), operation);
    return undefined;
  }
  if (change.area === "integration") {
    await one((tx) => tx.webhookSubscription.updateMany({ where: { id: change.target, ...teamWebhookWhere(teamId), active: expected }, data: { active: next } }), operation);
    return undefined;
  }
  await one((tx) => tx.betterAuthApiKey.updateMany({ where: { id: numericId(change.target), teamId, enabled: expected }, data: { enabled: next } }), operation);
  return undefined;
}
