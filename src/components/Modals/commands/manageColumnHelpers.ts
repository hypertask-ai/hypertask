import type { IAgent, IMember, IProject, IProjectsAll, ISection, IUser } from "@/models/model";
import globalConstants from "@/lib/constants";
import type { SectionAutoAssignTarget } from "@/lib/sectionAutoAssign";
import { countViewsShowingColumn } from "@/utils/helperFunctions/Views/ColumnAllViewsHelper";

export type BoardMembers = {
  members?: IMember[];
  owner?: IUser | null;
};

export const getManageColumnsQueryKey = (
  projectId: number | undefined,
  userId: number,
) => [globalConstants.GetAllManageColumnsPrefixKey, projectId, userId];

export const getMembersById = ({ members, owner }: BoardMembers) => {
  const map = new Map<number, IUser>();
  if (owner) map.set(owner.id, owner);
  for (const member of members ?? []) {
    if (member.user) map.set(member.user.id, member.user);
  }
  return map;
};

export const updateCachedProjects = (
  cached: IProjectsAll | undefined,
  updateProject: (project: IProject) => IProject,
): IProjectsAll | undefined =>
  cached
    ? {
        ...cached,
        updatedProjects: cached.updatedProjects.map(updateProject),
      }
    : cached;

export const applyAutoAssignToSections = (
  sections: ISection[] | undefined,
  sectionId: number,
  target: SectionAutoAssignTarget,
) =>
  sections?.map((section) =>
    (section.id ?? section.sectionId) === sectionId
      ? { ...section, ...target }
      : section,
  );

export const getColumnViewCounts = (
  project: IProject | null | undefined,
  section: ISection | null,
) => {
  const sectionId = section?.id ?? section?.sectionId;
  return project && sectionId
    ? countViewsShowingColumn(project, sectionId)
    : { visible: 0, total: 0 };
};

export const getAutoAssignName = (
  section: ISection | null,
  membersById: ReadonlyMap<number, IUser>,
  agentsById: ReadonlyMap<string, IAgent>,
) => {
  if (section?.autoAssignAgentId) {
    return agentsById.get(section.autoAssignAgentId)?.displayName || "Agent";
  }
  if (!section?.autoAssignUserId) return "Nobody";
  const member = membersById.get(section.autoAssignUserId);
  return member?.displayName || member?.email || "Member";
};

export const getNobodyOption = (assigned: boolean) =>
  ({ id: 0, displayName: "Nobody", assigned }) as IUser;
