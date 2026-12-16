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
type ColumnStore = Pick<Tx, "project" | "section" | "view" | "user_Project_View">;
type ViewColumnEntry = { id?: number; sectionId?: number; section_title?: string; title?: string; ranking?: string; visibility?: boolean };
const stale = "This setting changed since the preview. Ask for a fresh proposal.", unavailable = "These team settings are not available for your account.";
const listed = new Set(["board-general", "ai-models", "apiKeys", "skills", "webhooks", "management-keys"]);
const sectionSelect = { select: { id: true, section_title: true, ranking: true, visibility: true } };
const webhookWhere = (teamId: string): Prisma.WebhookSubscriptionWhereInput => ({ OR: [{ teamId, projectId: null }, { project: { teamId } }] });
const viewColumnEntries = (value: unknown): ViewColumnEntry[] => Array.isArray(value) ? value.filter((entry): entry is ViewColumnEntry => typeof entry === "object" && entry !== null) : [];
const columnVisibleIn = (columns: unknown, sectionId: number, fallback: boolean) => viewColumnEntries(columns).length ? isColumnVisibleInView(viewColumnEntries(columns), sectionId) : fallback;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
async function viewContext(store: ColumnStore, userId: number, projectId: number) {
  const project = await store.project.findFirst({ where: { id: projectId }, select: { project_view: { select: { id: true, default_view: true, user_project_views: { where: { userId }, select: { id: true, appliedView: true, unsavedView: true } } } } } });
  const projectView = project?.project_view, personal = projectView?.user_project_views?.[0] ?? null;
  return projectView ? { projectViewId: projectView.id, personal, defaultView: projectView.default_view ?? null } : null;
}
async function applicableView(store: ColumnStore, userId: number, projectId: number): Promise<{ id: string; board_columns_view: Prisma.JsonValue | null } | null> {
  const context = await viewContext(store, userId, projectId);
  return context?.personal?.unsavedView ?? context?.personal?.appliedView ?? context?.defaultView ?? null;
}
async function boardColumnEntries(store: ColumnStore, projectId: number): Promise<ViewColumnEntry[]> {
  const sections = await store.section.findMany({ where: { projectId, deleted: false }, ...sectionSelect, orderBy: [{ ranking: "asc" }, { id: "asc" }] });
  return sections.map((section) => ({ id: section.id, section_title: section.section_title, title: section.section_title, ranking: section.ranking, visibility: section.visibility }));
}
async function writeSectionVisibility(tx: Tx, sectionId: number, projectId: number, visible: boolean) {
  if ((await tx.section.updateMany({ where: { id: sectionId, projectId, deleted: false }, data: { visibility: visible } })).count !== 1) throw new Error(stale);
}
async function applyColumnChange(userId: number, projectId: number, sectionId: number, expected: boolean, next: boolean, operation?: Receipt, restore?: ColumnVisibilitySnapshot): Promise<ColumnVisibilitySnapshot | undefined> {
  return commit(async (tx) => {
    const section = await tx.section.findFirst({ where: { id: sectionId, projectId, deleted: false }, ...sectionSelect });
    if (!section) throw new Error("Column not found.");
    const context = await viewContext(tx, userId, projectId);
    const view = context?.personal?.unsavedView ?? context?.personal?.appliedView ?? context?.defaultView ?? null;
    if (columnVisibleIn(view?.board_columns_view, section.id, section.visibility) !== expected) throw new Error(stale);
    if (restore) {
      const currentView = restore.viewId ? await tx.view.findFirst({ where: { id: restore.viewId } }) : null;
      if (restore.viewId && !currentView) throw new Error(stale);
      const priorColumns = viewColumnEntries(restore.boardColumnsView), priorEntry = priorColumns.find((column) => (column.id ?? column.sectionId) === sectionId);
      const currentColumns = viewColumnEntries(currentView?.board_columns_view);
      const restored = priorEntry ? (currentColumns.some((column) => (column.id ?? column.sectionId) === sectionId) ? currentColumns.map((column) => (column.id ?? column.sectionId) === sectionId ? priorEntry : column) : [...currentColumns, priorEntry]) : currentColumns.filter((column) => (column.id ?? column.sectionId) !== sectionId);
      if (currentView && restore.createdDraft && JSON.stringify(restored) === JSON.stringify(priorColumns)) {
        await tx.user_Project_View.updateMany({ where: { unsavedViewId: currentView.id }, data: { unsavedViewId: null } });
        await tx.view.deleteMany({ where: { id: currentView.id } });
      } else if (currentView && (await tx.view.updateMany({ where: { id: currentView.id }, data: { board_columns_view: restored as unknown as Prisma.InputJsonValue } })).count !== 1) throw new Error(stale);
      await writeSectionVisibility(tx, sectionId, projectId, restore.sectionVisibility); return undefined;
    }
    const personal = context?.personal ?? null, existing = personal?.unsavedView ?? null, source = personal?.appliedView ?? context?.defaultView ?? null;
    const priorColumns = viewColumnEntries(existing ? existing.board_columns_view : source?.board_columns_view);
    const baseColumns = priorColumns.length ? priorColumns : await boardColumnEntries(tx, projectId);
    const nextColumns = applyColumnVisibility(baseColumns, section, next) as unknown as Prisma.InputJsonValue;
    let viewId = existing?.id ?? null;
    if (existing) {
      if ((await tx.view.updateMany({ where: { id: existing.id }, data: { board_columns_view: nextColumns } })).count !== 1) throw new Error(stale);
    } else if (context) {
      const created = await tx.view.create({ data: { ...(source ?? {}), id: undefined, createdAt: undefined, userId, project_view_id: context.projectViewId, title: null, slug: null, lastUsedAt: null, visibility: "Private", board_columns_view: nextColumns } as unknown as Prisma.ViewUncheckedCreateInput });
      viewId = created.id;
      if (personal) await tx.user_Project_View.updateMany({ where: { id: personal.id }, data: { unsavedViewId: created.id, appliedViewId: personal.appliedView?.id ?? null } });
      else await tx.user_Project_View.create({ data: { userId, project_view_id: context.projectViewId, appliedViewId: null, unsavedViewId: created.id } });
    }
    await writeSectionVisibility(tx, sectionId, projectId, next);
    return { viewId, boardColumnsView: existing ? priorColumns : baseColumns, sectionVisibility: section.visibility, createdDraft: Boolean(context && !existing) };
  }, operation);
}
async function board(userId: number, projectId: number) {
  const project = await prisma.project.findFirst({ where: { id: projectId, status: { not: "Deleted" }, OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null, status: "Accepted" } } }] }, select: { id: true, team: { select: { id: true, aiProviderSettings: true, googleAccount: { select: { userId: true } } } } } });
  if (!project?.team) throw new Error("Board not found or access denied.");
  return { id: project.id, team: project.team };
}
async function owned(userId: number, projectId: number) {
  const project = await board(userId, projectId);
  if (project.team.googleAccount.userId !== userId) throw new Error("Only the team owner can change this setting."); return project;
}
function numericId(target: string) {
  const id = /^[1-9]\d*$/.test(target) ? Number(target) : NaN;
  if (!Number.isSafeInteger(id)) throw new Error("Choose a listed item."); return id;
}
function providerSettings(settings: unknown, provider: string, enabled: boolean) {
  const current = isRecord(settings) ? { ...settings } : {}, bag = current.providers;
  return isRecord(bag) ? { ...current, providers: { ...bag, [provider]: enabled } } : { ...current, [provider]: enabled };
}
async function commit<T>(write: (tx: Tx) => Promise<T>, operation?: Receipt) {
  return prisma.$transaction(async (tx) => { const result = await write(tx); if (operation) await tx.aiSettingOperation.create({ data: operation }); return result; });
}
async function one(write: (tx: Tx) => Promise<{ count: number }>, operation?: Receipt) {
  await commit(async (tx) => { if ((await write(tx)).count !== 1) throw new Error(stale); return true; }, operation);
}
export async function readTeamAreaPage(userId: number, scope: SettingsScope) {
  if (!listed.has(scope.section) || !(await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId)) || !scope.projectId) return null;
  if (scope.section === "skills") return { skills: await prisma.aI_Skill.findMany({ where: { userId, projectId: null }, select: { id: true, name: true, enabled: true }, orderBy: { id: "asc" } }) };
  const project = await board(userId, scope.projectId);
  if (scope.section === "board-general") {
    const [columns, view] = await Promise.all([prisma.section.findMany({ where: { projectId: project.id, deleted: false }, ...sectionSelect, orderBy: { id: "asc" } }), applicableView(prisma, userId, project.id)]);
    return { columns: columns.map((column) => ({ id: column.id, title: column.section_title, visible: columnVisibleIn(view?.board_columns_view, column.id, column.visibility) })) };
  }
  if (project.team.googleAccount.userId !== userId) return { ownerOnly: true };
  const teamId = project.team.id;
  if (scope.section === "ai-models") return { providers: AI_PROVIDERS.map((provider) => ({ key: provider.key, enabled: resolveTeamProviderEnabled(project.team.aiProviderSettings, provider.key) })) };
  if (scope.section === "apiKeys") return { keys: await prisma.teamByokApiKey.findMany({ where: { teamId }, select: { provider: true, enabled: true }, orderBy: { provider: "asc" } }) };
  if (scope.section === "webhooks") return { webhooks: await prisma.webhookSubscription.findMany({ where: webhookWhere(teamId), select: { id: true, active: true }, orderBy: { id: "asc" } }) };
  return { keys: await prisma.betterAuthApiKey.findMany({ where: { teamId }, select: { id: true, name: true, enabled: true }, orderBy: { id: "asc" } }) };
}
export async function readTeamArea(userId: number, scope: SettingsScope, change: TeamChange) {
  if (!(await isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId))) throw new Error(unavailable);
  if (change.area === "notification-default") {
    if (change.target !== "email") throw new Error("Choose the email notification switch.");
    const settings = await prisma.userSetting.findUnique({ where: { userId }, select: { notification: true } });
    if (!settings) throw new Error("User settings not found"); return { label: "Email notifications", value: settings.notification };
  }
  if (!scope.projectId) throw new Error("Select a board first.");
  if (change.area === "column") {
    const sectionId = numericId(change.target), projectId = (await board(userId, scope.projectId)).id;
    const [column, view] = await Promise.all([prisma.section.findFirst({ where: { id: sectionId, projectId, deleted: false }, ...sectionSelect }), applicableView(prisma, userId, projectId)]);
    if (!column) throw new Error("Column not found."); return { label: `${column.section_title} column visible`, value: columnVisibleIn(view?.board_columns_view, column.id, column.visibility) };
  }
  if (change.area === "skill") {
    const skill = await prisma.aI_Skill.findFirst({ where: { id: numericId(change.target), userId, projectId: null }, select: { name: true, enabled: true } });
    if (!skill) throw new Error("Skill not found or access denied."); return { label: `${skill.name} skill`, value: skill.enabled };
  }
  const project = await owned(userId, scope.projectId), teamId = project.team.id;
  if (change.area === "ai-model") {
    if (!isAiProviderKey(change.target)) throw new Error("Unknown AI provider."); return { label: `${AI_PROVIDERS.find((provider) => provider.key === change.target)?.label ?? change.target} models`, value: resolveTeamProviderEnabled(project.team.aiProviderSettings, change.target) };
  }
  if (change.area === "ai-key") {
    if (!isByokProviderKey(change.target)) throw new Error("Unknown AI key.");
    const key = await prisma.teamByokApiKey.findFirst({ where: { teamId, provider: change.target }, select: { enabled: true, provider: true } });
    if (!key) throw new Error("Add the key on the Bring your own key page first."); return { label: `${key.provider} key enabled`, value: key.enabled };
  }
  if (change.area === "integration") {
    const hook = await prisma.webhookSubscription.findFirst({ where: { id: change.target, ...webhookWhere(teamId) }, select: { active: true } });
    if (!hook) throw new Error("Webhook not found."); return { label: "Webhook active", value: hook.active };
  }
  const token = await prisma.betterAuthApiKey.findFirst({ where: { id: numericId(change.target), teamId }, select: { name: true, enabled: true } });
  if (!token) throw new Error("Management key not found."); return { label: `${token.name || "Management key"} enabled`, value: token.enabled };
}
export async function applyTeamArea(userId: number, scope: SettingsScope, change: TeamChange, expected: boolean, next: boolean, operation?: Receipt, restore?: ColumnVisibilitySnapshot): Promise<ColumnVisibilitySnapshot | undefined> {
  if ((await readTeamArea(userId, scope, change)).value !== expected) throw new Error(stale);
  if (change.area === "notification-default") { await one((tx) => tx.userSetting.updateMany({ where: { userId, notification: expected }, data: { notification: next } }), operation); return undefined; }
  const projectId = scope.projectId; if (!projectId) throw new Error("Select a board first.");
  if (change.area === "column") return applyColumnChange(userId, projectId, numericId(change.target), expected, next, operation, restore);
  if (change.area === "skill") { await one((tx) => tx.aI_Skill.updateMany({ where: { id: numericId(change.target), userId, projectId: null, enabled: expected }, data: { enabled: next } }), operation); return undefined; }
  const teamId = (await owned(userId, projectId)).team.id;
  if (change.area === "ai-model") {
    if (!isAiProviderKey(change.target)) throw new Error("Unknown AI provider."); const provider = change.target;
    await commit(async (tx) => {
      const team = await tx.team.findUnique({ where: { id: teamId }, select: { aiProviderSettings: true } });
      if (resolveTeamProviderEnabled(team?.aiProviderSettings, provider) !== expected) throw new Error(stale);
      const stored = providerSettings(team?.aiProviderSettings, provider, next);
      if (resolveTeamProviderEnabled(stored, provider) !== next) throw new Error("Turn off GDPR safe mode before enabling this provider.");
      await tx.team.update({ where: { id: teamId }, data: { aiProviderSettings: stored as Prisma.InputJsonValue } });
    }, operation); return undefined;
  }
  if (change.area === "ai-key") { await one((tx) => tx.teamByokApiKey.updateMany({ where: { teamId, provider: change.target, enabled: expected }, data: { enabled: next } }), operation); return undefined; }
  if (change.area === "integration") { await one((tx) => tx.webhookSubscription.updateMany({ where: { id: change.target, ...webhookWhere(teamId), active: expected }, data: { active: next } }), operation); return undefined; }
  await one((tx) => tx.betterAuthApiKey.updateMany({ where: { id: numericId(change.target), teamId, enabled: expected }, data: { enabled: next } }), operation); return undefined;
}
