import type { ProjectId, UserId } from "@/lib/ids";
import type { IAgent, IMember, IProject, IProjectsAll, ITeam, IUser } from "@/models/model";
import type { FirstScreenInitialModel, FirstScreenWireValue } from "./contract";
import type { BoardTasksPayload } from "./boardPayload";

export const BOARD_DOCUMENT_ROUTE_HEADER = "x-ht-board-document-route";
export const BOARD_DOCUMENT_TIMEOUT_MS = 800;

export type BoardDocument = FirstScreenInitialModel<FirstScreenWireValue> & {
  data: {
    user: IUser;
    payload: BoardTasksPayload;
    projects: IProjectsAll;
    projectId: ProjectId | number;
  };
};

export function getBoardDocument(snapshot: FirstScreenInitialModel<FirstScreenWireValue> | null, accountId: UserId | number, projectId?: ProjectId | number | null): BoardDocument | null {
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.scope.accountId !== accountId || snapshot.scope.route !== "/project" ||
      snapshot.authorization.outcome !== "authorized" || snapshot.flags.accountId !== accountId ||
      !Number.isFinite(Date.parse(snapshot.fetchedAt)) || snapshot.completeness !== "complete") return null;
  const data = snapshot.data as unknown as BoardDocument["data"];
  return data?.user?.id === accountId && data.projects?.accountId === accountId &&
    data.payload?.project?.id === data.projectId &&
    (projectId === undefined || projectId === data.projectId)
    ? snapshot as BoardDocument : null;
}

export function mergeBoardDocumentProjects(current: IProjectsAll | undefined, incoming: IProjectsAll): IProjectsAll {
  if (!current || current.accountId !== incoming.accountId) return incoming;
  const active = incoming.updatedProjects[0];
  const projects = current.updatedProjects.filter(project => project.id !== active.id);
  return { ...current, ...incoming, updatedProjects: [active, ...projects],
    projectsCompleteness: current.projectsCompleteness === "all-authorized" ? "all-authorized" : "active-board-only" };
}

export function projectBoardDocumentUser(user: IUser): IUser {
  const { id, uid, displayName, photoURL, email, joinedAt, UserSettingId, accountId, UserSetting } = user;
  return JSON.parse(JSON.stringify({ id, uid, displayName, photoURL, email, joinedAt, UserSettingId, accountId,
    UserSetting: UserSetting ? { id: UserSetting.id, onboardingTourStatus: UserSetting.onboardingTourStatus,
      onboardingTutorialStatus: UserSetting.onboardingTutorialStatus, trialStatus: UserSetting.trialStatus, notification: UserSetting.notification } : undefined })) as IUser;
}

type BoardProjectRead = IProject & { seeded?: boolean; issuedUniqueIndex?: number; targetDate?: Date | string | null };

const BOARD_WIRE_PROJECT_KEYS = [
  "id", "name", "title", "ownerId", "createdAt", "status", "googleAccountId", "teamId", "sorting_mode",
  "uniqueIdentifier", "issuedUniqueIndex", "timeTrackingEnabled", "showTimeTotals", "stalenessEnabled",
  "staleWarnDays", "staleHotDays", "staleNudgeEnabled", "autoArchiveAfterDays", "cyclesEnabled", "cycles",
  "_count", "section", "sections", "seeded", "targetDate", "project_view",
] as const satisfies readonly (keyof BoardProjectRead)[];
const BOARD_WIRE_TEAM_KEYS = [
  "id", "title", "activeSubscriptionPlanId", "compedUntil", "compedPlan", "totalSeats", "googleAccountId",
] as const satisfies readonly (keyof ITeam)[];
const BOARD_WIRE_MEMBER_KEYS = [
  "id", "projectId", "userId", "agentId", "status", "role", "invitedAt", "acceptedAt",
] as const satisfies readonly (keyof IMember)[];
const BOARD_WIRE_PERSON_KEYS = ["id", "displayName", "photoURL"] as const satisfies readonly (keyof IUser)[];
const BOARD_WIRE_AGENT_KEYS = [
  "id", "userId", "displayName", "photoURL", "createdAt", "revokedAt", "runtimeType", "heartbeatAt", "permissions",
] as const satisfies readonly (keyof IAgent)[];

function pickFields<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter(key => key in source).map(key => [key, source[key]])) as Pick<T, K>;
}

function buildBoardWireProject(project: BoardProjectRead) {
  const { team, owner, members } = project;
  return {
    ...pickFields(project, BOARD_WIRE_PROJECT_KEYS),
    owner: owner && pickFields(owner, BOARD_WIRE_PERSON_KEYS),
    members: members?.map(member => ({
      ...pickFields(member, BOARD_WIRE_MEMBER_KEYS),
      user: member.user && pickFields(member.user, BOARD_WIRE_PERSON_KEYS),
      agent: member.agent && pickFields(member.agent, BOARD_WIRE_AGENT_KEYS),
    })),
    team: team && {
      ...pickFields(team, BOARD_WIRE_TEAM_KEYS),
      subscriptionPlan: team.subscriptionPlan?.map(plan => pickFields(plan, ["priceId", "subscriptionStatus"])),
      byokApiKeys: team.byokApiKeys?.map(key => pickFields(key, ["provider", "enabled", "alwaysUse"])),
      team_activity: team.team_activity && pickFields(team.team_activity, ["hasCompletedTrial"]),
    },
  };
}

export type BoardWireProject = ReturnType<typeof buildBoardWireProject>;

export function projectListedBoardDocumentPayload({ project, tasks, allViews }: BoardTasksPayload): BoardTasksPayload {
  const wireProject: BoardWireProject | undefined = project && buildBoardWireProject(project);
  return JSON.parse(JSON.stringify({ project: wireProject, tasks, allViews })) as BoardTasksPayload;
}

export function projectBoardDocumentPayload(payload: BoardTasksPayload): BoardTasksPayload {
  const wire = JSON.parse(JSON.stringify(payload)) as BoardTasksPayload;
  const project = wire.project as (IProject & Record<string, any>) | undefined;
  if (project) {
    delete project.ai_custom_instructions;
    if (project.team) {
      delete (project.team as unknown as Record<string, unknown>).stripe_customer_id;
      delete (project.team as unknown as Record<string, unknown>).googleAccount;
      delete project.team.allowedEmailDomains;
      project.team.subscriptionPlan?.forEach(plan => { delete (plan as unknown as Record<string, unknown>).subscriptionId; });
    }
    if (project.owner) delete project.owner.email;
    project.members?.forEach(member => { if (member.user) delete member.user.email; });
  }
  return wire;
}
