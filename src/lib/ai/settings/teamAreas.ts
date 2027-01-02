import { LogType, Status, Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { ProjectId, SectionId, TeamId, UserId } from "@/lib/ids";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9282_TEAM_SETTINGS_CHAT_FLAG } from "@/lib/flags/definitions/htpr-9282-team-settings-chat";
import { AI_PROVIDERS, getAiProviderByByokKey, isAiProviderKey, isByokProviderKey, isByokProviderRestrictedInGdprSafeMode, isGdprSafeModeEnabled, resolveTeamProviderEnabled } from "@/lib/aiProviders";
import { applyColumnVisibility, isColumnVisibleInView } from "@/utils/controllers/section/viewColumnVisibility";
import { withLockedTeamAiSettings } from "@/utils/controllers/teams/updateTeamAiSettingsAtomically";
import { decryptByokSecret } from "@/lib/crypto/byokCipher";
import { parseCustomEndpointConfig } from "@/lib/ai/customEndpoint";
import { readWhenEnabled, settledValue } from "./settledReads";
import type { ColumnVisibilitySnapshot, SettingChange, SettingsScope } from "./catalog";
type TeamChange = Extract<SettingChange, { kind: "team-area" }>;
type Receipt = { id: string; userId: UserId; proposalId: string; action: string };
type Tx = Prisma.TransactionClient;
export type TeamAreaState = { label: string; value: boolean; teamId?: TeamId };
type ColumnStore = Pick<Tx, "project" | "section" | "view" | "user_Project_View">;
type ViewColumnEntry = { id?: number; sectionId?: SectionId; section_title?: string; title?: string; ranking?: string; visibility?: boolean };
const stale = "This setting changed since the preview. Ask for a fresh proposal.", unavailable = "These team settings are not available for your account.";
const listed = new Set(["board-general", "ai-models", "apiKeys", "skills", "webhooks", "management-keys"]);
const sectionSelect = { select: { id: true, section_title: true, ranking: true, visibility: true } };
const webhookWhere = (teamId: TeamId): Prisma.WebhookSubscriptionWhereInput => ({ OR: [{ teamId, projectId: null }, { project: { teamId } }] });
const viewColumnEntries = (value: unknown): ViewColumnEntry[] => Array.isArray(value) ? value.filter((entry): entry is ViewColumnEntry => typeof entry === "object" && entry !== null) : [];
const columnVisibleIn = (columns: unknown, sectionId: SectionId, fallback: boolean) => viewColumnEntries(columns).length ? isColumnVisibleInView(viewColumnEntries(columns), sectionId) : fallback;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
async function viewContext(store: ColumnStore, userId: UserId, projectId: ProjectId) { const project = await store.project.findFirst({ where: { id: projectId }, relationLoadStrategy: "join", select: { project_view: { select: { id: true, default_view: true, user_project_views: { where: { userId }, select: { id: true, appliedView: true, unsavedView: true } } } } } }), projectView = project?.project_view, personal = projectView?.user_project_views?.[0] ?? null; return projectView ? { projectViewId: projectView.id, personal, defaultView: projectView.default_view ?? null } : null; }
async function applicableView(store: ColumnStore, userId: UserId, projectId: ProjectId): Promise<{ id: string; board_columns_view: Prisma.JsonValue | null } | null> { const context = await viewContext(store, userId, projectId); return context?.personal?.unsavedView ?? context?.personal?.appliedView ?? context?.defaultView ?? null; }
async function boardColumnEntries(store: ColumnStore, projectId: ProjectId): Promise<ViewColumnEntry[]> { const sections = await store.section.findMany({ where: { projectId, deleted: false }, ...sectionSelect, orderBy: [{ ranking: "asc" }, { id: "asc" }] }); return sections.map((section) => ({ id: section.id, section_title: section.section_title, title: section.section_title, ranking: section.ranking, visibility: section.visibility })); }
async function writeSectionVisibility(tx: Tx, sectionId: SectionId, projectId: ProjectId, visible: boolean) { if ((await tx.section.updateMany({ where: { id: sectionId, projectId, deleted: false }, data: { visibility: visible } })).count !== 1) throw new Error(stale); }
async function writeViewColumns(tx: Tx, viewId: string, columns: Prisma.InputJsonValue) { if ((await tx.view.updateMany({ where: { id: viewId }, data: { board_columns_view: columns } })).count !== 1) throw new Error(stale); }
async function applyColumnChange(userId: UserId, projectId: ProjectId, sectionId: SectionId, expected: boolean, next: boolean, operation?: Receipt, restore?: ColumnVisibilitySnapshot): Promise<ColumnVisibilitySnapshot | undefined> {
  return commit(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
    const [section, context] = await Promise.all([
      tx.section.findFirst({ where: { id: sectionId, projectId, deleted: false }, ...sectionSelect }),
      viewContext(tx, userId, projectId),
    ]);
    if (!section) throw new Error("Column not found.");
    const view = context?.personal?.unsavedView ?? context?.personal?.appliedView ?? context?.defaultView ?? null;
    if (columnVisibleIn(view?.board_columns_view, section.id as SectionId, section.visibility) !== expected) throw new Error(stale);
    if (restore) {
      const currentView = restore.viewId ? await tx.view.findFirst({ where: { id: restore.viewId }, select: { id: true, board_columns_view: true } }) : null;
      if (restore.viewId && !currentView) throw new Error(stale);
      const priorColumns = viewColumnEntries(restore.boardColumnsView), priorEntry = priorColumns.find((column) => (column.id ?? column.sectionId) === sectionId);
      const currentColumns = viewColumnEntries(currentView?.board_columns_view);
      const restored = priorEntry ? (currentColumns.some((column) => (column.id ?? column.sectionId) === sectionId) ? currentColumns.map((column) => (column.id ?? column.sectionId) === sectionId ? priorEntry : column) : [...currentColumns, priorEntry]) : currentColumns.filter((column) => (column.id ?? column.sectionId) !== sectionId);
      if (currentView) await Promise.all([writeViewColumns(tx, currentView.id, restored as unknown as Prisma.InputJsonValue), writeSectionVisibility(tx, sectionId, projectId, restore.sectionVisibility)]);
      else await writeSectionVisibility(tx, sectionId, projectId, restore.sectionVisibility);
      return undefined;
    }
    const personal = context?.personal ?? null, existing = personal?.unsavedView ?? null, source = personal?.appliedView ?? context?.defaultView ?? null;
    const priorColumns = viewColumnEntries(existing ? existing.board_columns_view : source?.board_columns_view);
    const baseColumns = priorColumns.length ? priorColumns : await boardColumnEntries(tx, projectId);
    const nextColumns = applyColumnVisibility(baseColumns, section, next) as unknown as Prisma.InputJsonValue;
    let viewId = existing?.id ?? null;
    if (existing) {
      await Promise.all([writeViewColumns(tx, existing.id, nextColumns), writeSectionVisibility(tx, sectionId, projectId, next)]);
    } else if (context) {
      const created = await tx.view.create({ data: { ...(source ?? {}), id: undefined, createdAt: undefined, userId, project_view_id: context.projectViewId, title: null, slug: null, lastUsedAt: null, visibility: "Private", board_columns_view: nextColumns } as unknown as Prisma.ViewUncheckedCreateInput, select: { id: true } });
      viewId = created.id;
      await Promise.all([
        personal
          ? tx.user_Project_View.updateMany({ where: { id: personal.id }, data: { unsavedViewId: created.id, appliedViewId: personal.appliedView?.id ?? null } })
          : tx.user_Project_View.create({ data: { userId, project_view_id: context.projectViewId, appliedViewId: null, unsavedViewId: created.id }, select: { id: true } }),
        writeSectionVisibility(tx, sectionId, projectId, next),
      ]);
    } else {
      await writeSectionVisibility(tx, sectionId, projectId, next);
    }
    return { viewId, boardColumnsView: existing ? priorColumns : baseColumns, sectionVisibility: section.visibility };
  }, operation);
}
async function board(userId: UserId, projectId: ProjectId) {
  const project = await prisma.project.findFirst({ where: { id: projectId, status: { not: "Deleted" }, OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null, status: "Accepted" } } }] }, relationLoadStrategy: "join", select: { id: true, team: { select: { id: true, aiProviderSettings: true, googleAccount: { select: { userId: true } } } } } });
  if (!project?.team) throw new Error("Board not found or access denied.");
  return { id: project.id as ProjectId, team: project.team };
}
async function owned(userId: UserId, projectId: ProjectId) { const project = await board(userId, projectId); if (project.team.googleAccount.userId !== userId) throw new Error("Only the team owner can change this setting."); return project; }
function requireProjectId(scope: SettingsScope) { if (!scope.projectId) throw new Error("Select a board first."); return scope.projectId as ProjectId; }
function refuseUnavailable(): never { throw new Error(unavailable); }
function numericId(target: string) { const id = /^[1-9]\d*$/.test(target) ? Number(target) : NaN; if (!Number.isSafeInteger(id)) throw new Error("Choose a listed item."); return id; }
function providerSettings(settings: unknown, provider: string, enabled: boolean) { const current = isRecord(settings) ? { ...settings } : {}, bag = current.providers; return isRecord(bag) ? { ...current, providers: { ...bag, [provider]: enabled } } : { ...current, [provider]: enabled }; }
function teamAuditRow(receipt: Receipt, teamId: TeamId, label: string, change: TeamChange, from: boolean, to: boolean) { return { type: LogType.Team, status: Status.Normal, LoggedById: receipt.userId, log: JSON.stringify({ event: "ai_team_setting", action: receipt.action, who: receipt.userId, what: label, kind: change.kind, from, to, teamId, proposalId: receipt.proposalId }) }; }
async function record(tx: Tx, operation: Receipt, audit?: (receipt: Receipt) => ReturnType<typeof teamAuditRow>) {
  if (!audit) { await tx.aiSettingOperation.create({ data: operation, select: { id: true } }); return; }
  await Promise.all([tx.aiSettingOperation.create({ data: operation, select: { id: true } }), tx.logs.create({ data: audit(operation), select: { id: true } })]);
}
async function commit<T>(write: (tx: Tx) => Promise<T>, operation?: Receipt, audit?: Parameters<typeof record>[2]) { return prisma.$transaction(async (tx) => { const result = await write(tx); if (operation) await record(tx, operation, audit); return result; }); }
async function one(write: (tx: Tx) => Promise<{ count: number }>, operation?: Receipt, audit?: Parameters<typeof record>[2]) { await commit(async (tx) => { if ((await write(tx)).count !== 1) throw new Error(stale); return true; }, operation, audit); }
export async function readTeamAreaPage(userId: UserId, scope: SettingsScope) {
  const projectId = scope.projectId as ProjectId | undefined;
  if (!listed.has(scope.section) || !projectId) return null;
  const enabled = isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId);
  if (scope.section === "skills") {
    const skills = await readWhenEnabled(enabled, async () => prisma.aI_Skill.findMany({ where: { userId, projectId: null }, select: { id: true, name: true, enabled: true }, orderBy: { id: "asc" } }), () => null);
    return skills && { skills };
  }
  const project = await readWhenEnabled(enabled, () => board(userId, projectId), () => null);
  if (!project) return null;
  if (scope.section === "board-general") {
    const [columns, view] = await Promise.all([prisma.section.findMany({ where: { projectId: project.id, deleted: false }, ...sectionSelect, orderBy: { id: "asc" } }), applicableView(prisma, userId, project.id)]);
    return { columns: columns.map((column) => ({ id: column.id, title: column.section_title, visible: columnVisibleIn(view?.board_columns_view, column.id as SectionId, column.visibility) })) };
  }
  if (project.team.googleAccount.userId !== userId) return { ownerOnly: true };
  const teamId = project.team.id as TeamId;
  if (scope.section === "ai-models") return { providers: AI_PROVIDERS.map((provider) => ({ key: provider.key, enabled: resolveTeamProviderEnabled(project.team.aiProviderSettings, provider.key) })) };
  if (scope.section === "apiKeys") return { keys: await prisma.teamByokApiKey.findMany({ where: { teamId }, select: { provider: true, enabled: true }, orderBy: { provider: "asc" } }) };
  if (scope.section === "webhooks") return { webhooks: await prisma.webhookSubscription.findMany({ where: webhookWhere(teamId), select: { id: true, active: true }, orderBy: { id: "asc" } }) };
  return { keys: await prisma.betterAuthApiKey.findMany({ where: { teamId }, select: { id: true, name: true, enabled: true }, orderBy: { id: "asc" } }) };
}
export async function readTeamAreaState(userId: UserId, scope: SettingsScope, change: TeamChange): Promise<TeamAreaState> {
  const enabled = isFeatureEnabled(HTPR_9282_TEAM_SETTINGS_CHAT_FLAG, userId);
  if (change.area === "notification-default") {
    const settings = await readWhenEnabled(enabled, async () => {
      if (change.target !== "email") throw new Error("Choose the email notification switch.");
      return prisma.userSetting.findUnique({ where: { userId }, select: { notification: true } });
    }, refuseUnavailable);
    if (!settings) throw new Error("User settings not found"); return { label: "Email notifications", value: settings.notification };
  }
  if (change.area === "column") {
    const { column, view } = await readWhenEnabled(enabled, async () => {
      const projectId = requireProjectId(scope), sectionId = numericId(change.target);
      const [boardRead, columnRead, viewRead] = await Promise.allSettled([
        board(userId, projectId),
        prisma.section.findFirst({ where: { id: sectionId, projectId, deleted: false }, ...sectionSelect }),
        applicableView(prisma, userId, projectId),
      ]);
      settledValue(boardRead);
      return { column: settledValue(columnRead), view: settledValue(viewRead) };
    }, refuseUnavailable);
    if (!column) throw new Error("Column not found."); return { label: `${column.section_title} column visible`, value: columnVisibleIn(view?.board_columns_view, column.id as SectionId, column.visibility) };
  }
  if (change.area === "skill") {
    const skill = await readWhenEnabled(enabled, async () => {
      requireProjectId(scope);
      return prisma.aI_Skill.findFirst({ where: { id: numericId(change.target), userId, projectId: null }, select: { name: true, enabled: true } });
    }, refuseUnavailable);
    if (!skill) throw new Error("Skill not found or access denied."); return { label: `${skill.name} skill`, value: skill.enabled };
  }
  const project = await readWhenEnabled(enabled, async () => owned(userId, requireProjectId(scope)), refuseUnavailable), teamId = project.team.id as TeamId;
  if (change.area === "ai-model") {
    if (!isAiProviderKey(change.target)) throw new Error("Unknown AI provider."); return { label: `${AI_PROVIDERS.find((provider) => provider.key === change.target)?.label ?? change.target} models`, value: resolveTeamProviderEnabled(project.team.aiProviderSettings, change.target), teamId };
  }
  if (change.area === "ai-key") {
    if (!isByokProviderKey(change.target)) throw new Error("Unknown AI key.");
    const key = await prisma.teamByokApiKey.findFirst({ where: { teamId, provider: change.target }, select: { enabled: true, provider: true } });
    if (!key) throw new Error("Add the key on the Bring your own key page first."); return { label: `${key.provider} key enabled`, value: key.enabled, teamId };
  }
  if (change.area === "integration") {
    const hook = await prisma.webhookSubscription.findFirst({ where: { id: change.target, ...webhookWhere(teamId) }, select: { active: true } });
    if (!hook) throw new Error("Webhook not found."); return { label: "Webhook active", value: hook.active, teamId };
  }
  const token = await prisma.betterAuthApiKey.findFirst({ where: { id: numericId(change.target), teamId }, select: { name: true, enabled: true } });
  if (!token) throw new Error("Management key not found."); return { label: `${token.name || "Management key"} enabled`, value: token.enabled, teamId };
}
export async function readTeamArea(userId: UserId, scope: SettingsScope, change: TeamChange) {
  const { label, value } = await readTeamAreaState(userId, scope, change);
  return { label, value };
}
export async function applyTeamArea(userId: UserId, scope: SettingsScope, change: TeamChange, expected: boolean, next: boolean, operation?: Receipt, restore?: ColumnVisibilitySnapshot, preRead?: TeamAreaState): Promise<ColumnVisibilitySnapshot | undefined> {
  const current = preRead ?? await readTeamAreaState(userId, scope, change); if (current.value !== expected) throw new Error(stale);
  if (change.area === "notification-default") { await one((tx) => tx.userSetting.updateMany({ where: { userId, notification: expected }, data: { notification: next } }), operation); return undefined; }
  const projectId = scope.projectId as ProjectId | undefined; if (!projectId) throw new Error("Select a board first.");
  if (change.area === "column") return applyColumnChange(userId, projectId, numericId(change.target) as SectionId, expected, next, operation, restore);
  if (change.area === "skill") { await one((tx) => tx.aI_Skill.updateMany({ where: { id: numericId(change.target), userId, projectId: null, enabled: expected }, data: { enabled: next } }), operation); return undefined; }
  const teamId = current.teamId; if (!teamId) throw new Error(unavailable);
  const audit = (receipt: Receipt) => teamAuditRow(receipt, teamId, current.label, change, expected, next);
  if (change.area === "ai-model") {
    if (!isAiProviderKey(change.target)) throw new Error("Unknown AI provider."); const provider = change.target;
    await withLockedTeamAiSettings(teamId, async (tx, current) => {
      if (resolveTeamProviderEnabled(current, provider) !== expected) throw new Error(stale);
      const stored = providerSettings(current, provider, next);
      if (resolveTeamProviderEnabled(stored, provider) !== next) throw new Error("Turn off GDPR safe mode before enabling this provider.");
      await Promise.all([
        tx.team.update({ where: { id: teamId }, data: { aiProviderSettings: stored as Prisma.InputJsonValue }, select: { id: true } }),
        operation && record(tx, operation, audit),
      ]);
    }); return undefined;
  }
  if (change.area === "ai-key") {
    if (!isByokProviderKey(change.target)) throw new Error("Unknown AI key.");
    const provider = change.target;
    await withLockedTeamAiSettings(teamId, async (tx, current) => {
      if (next && isGdprSafeModeEnabled(current)) {
        if (isByokProviderRestrictedInGdprSafeMode(provider)) throw new Error("Turn off GDPR safe mode before using this provider.");
        if (provider === "custom") {
          const saved = await tx.teamByokApiKey.findFirst({ where: { teamId, provider }, select: { ciphertext: true } });
          const config = saved?.ciphertext ? parseCustomEndpointConfig(decryptByokSecret(saved.ciphertext)) : null;
          if (!config?.gdprCompliant) throw new Error("Confirm the custom endpoint operates under an EU/US data agreement before using it in GDPR safe mode");
        }
      }
      const updated = await tx.teamByokApiKey.updateManyAndReturn({ where: { teamId, provider, enabled: expected }, data: { enabled: next, ...(next ? {} : { alwaysUse: false }) }, select: { enabled: true, ciphertext: true } });
      if (updated.length !== 1) throw new Error(stale);
      const aiProvider = getAiProviderByByokKey(provider), key = updated[0];
      await Promise.all([
        aiProvider && key.enabled && key.ciphertext?.trim() && tx.team.update({ where: { id: teamId }, data: { aiProviderSettings: providerSettings(current, aiProvider.key, true) as Prisma.InputJsonValue }, select: { id: true } }),
        operation && record(tx, operation, audit),
      ]);
    });
    return undefined;
  }
  if (change.area === "integration") { await one((tx) => tx.webhookSubscription.updateMany({ where: { id: change.target, ...webhookWhere(teamId), active: expected }, data: { active: next } }), operation, audit); return undefined; }
  await one((tx) => tx.betterAuthApiKey.updateMany({ where: { id: numericId(change.target), teamId, enabled: expected }, data: { enabled: next } }), operation, audit); return undefined;
}
