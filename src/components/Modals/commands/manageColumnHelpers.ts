import type {
  IAgent,
  IMember,
  IProject,
  IProjectsAll,
  ISection,
  ITask,
  IUser,
} from "@/models/model";

type ColumnId = ISection["id"];
type ProjectEdit = (project: IProject) => IProject;
type ColumnListEdit = (
  list?: ISection[],
  original?: ISection[],
) => ISection[] | undefined;

export type ColumnEdits = {
  section_title?: string;
  isDone?: boolean;
  wipLimit?: number | null;
};

const isColumn = (columnId: ColumnId) => (section: ISection) =>
  (section.id ?? section.sectionId) === columnId;

const isActiveTask = (task: ITask) => !task.status || task.status === "Normal";

export const buildMembersById = (boardMembers: unknown) => {
  const boardData = (boardMembers ?? {}) as {
    members?: IMember[];
    owner?: IUser | null;
  };
  const map = new Map<IUser["id"], IUser>();
  if (boardData.owner) map.set(boardData.owner.id, boardData.owner);
  for (const member of boardData.members ?? []) {
    if (member.user) map.set(member.user.id, member.user);
  }
  return map;
};

export const updateColumnList = (
  sections: ISection[],
  updatedSection: ISection,
  update: "Delete" | "Others",
): ISection[] =>
  update === "Delete"
    ? sections.filter((section) => section.id !== updatedSection.id)
    : sections.map((section) =>
        section.id === updatedSection.id
          ? { ...section, ...updatedSection }
          : section,
      );

export const getColumnsQueryKey = (
  prefix: string,
  projectId: IProject["id"] | undefined,
  userId: IUser["id"],
) => [prefix, projectId, userId];

export const findCachedProject = (
  cached: IProjectsAll | undefined,
  projectId: IProject["id"] | undefined,
) => cached?.updatedProjects.find((project) => project.id === projectId);

export const mapCachedProjects =
  (update: ProjectEdit) => (cached: IProjectsAll | undefined) =>
    cached
      ? { ...cached, updatedProjects: cached.updatedProjects.map(update) }
      : cached;

export const mapProjectList =
  (update: ProjectEdit) => (projects: IProject[] | undefined) =>
    projects?.map(update);

export const editProjectById =
  (projectId: IProject["id"], edit: ProjectEdit): ProjectEdit =>
  (project) =>
    project.id === projectId ? edit(project) : project;

export const editProjectColumns = (
  projectId: IProject["id"],
  edit: ColumnListEdit,
  original?: IProject,
): ProjectEdit =>
  editProjectById(projectId, (project) => ({
    ...project,
    section: edit(project.section, original?.section),
    sections: edit(project.sections, original?.sections) ?? project.sections,
    filteredSections:
      edit(project.filteredSections, original?.filteredSections) ??
      project.filteredSections,
  }));

export const patchColumn =
  (columnId: ColumnId, patch: Partial<ISection>): ColumnListEdit =>
  (list) =>
    list?.map((section) =>
      isColumn(columnId)(section) ? { ...section, ...patch } : section,
    );

export const patchOpenColumn =
  (columnId: ColumnId, patch: Partial<ISection>) => (section: ISection | null) =>
    section && isColumn(columnId)(section) ? { ...section, ...patch } : section;

export const removeColumn =
  (columnId: ColumnId): ColumnListEdit =>
  (list) =>
    list?.every(isColumn(columnId))
      ? list
      : list?.filter((section) => !isColumn(columnId)(section));

export const restoreColumn =
  (columnId: ColumnId): ColumnListEdit =>
  (list, original) => {
    const matches = isColumn(columnId);
    const index = original?.findIndex(matches) ?? -1;
    if (!list || !original || index < 0 || list.some(matches)) return list;
    return [...list.slice(0, index), original[index], ...list.slice(index)];
  };

export const isOnlyColumn = (columnId: ColumnId, list?: ISection[]) =>
  Boolean(list?.length && list.every(isColumn(columnId)));

export const isLastColumnWithCards = (section: ISection, project: IProject) => {
  const sectionId = section.id ?? section.sectionId;
  if (typeof sectionId !== "number") return false;
  const columns = project.section ?? project.sections;
  const matches = isColumn(sectionId);
  if (
    !columns.some(matches) ||
    columns.some((candidate) => !candidate.deleted && !matches(candidate))
  ) {
    return false;
  }
  return (
    (project.tasks ?? []).some(
      (task) =>
        isActiveTask(task) &&
        (task.sectionId === sectionId || task.section === section.section_title),
    ) ||
    [project.section, project.sections, project.filteredSections].some((list) =>
      list?.some(
        (candidate) => matches(candidate) && candidate.items?.some(isActiveTask),
      ),
    )
  );
};

export const isLastColumnRefusal = (error: unknown) => {
  const response = (error as {
    response?: { status?: number; data?: { code?: string; message?: unknown } };
  } | null)?.response;
  return (
    response?.status === 400 &&
    response.data?.code === "LAST_COLUMN_HAS_CARDS" &&
    typeof response.data.message === "string"
  );
};

export const getColumnPatch = (
  section: ISection,
  saveMode?: string,
): Partial<ISection> => {
  if (saveMode === "LIMIT") return { wipLimit: section.wipLimit };
  if (saveMode === "RENAME") {
    return { section_title: section.section_title, isDone: section.isDone };
  }
  return section;
};

export const getRenamedFields = (
  title: string,
  isDone: boolean,
  edits?: ColumnEdits,
) => ({
  section_title: edits?.section_title ?? title,
  isDone: edits?.isDone ?? isDone,
});

export const getTaskCountLabel = (taskCount: number) =>
  `${taskCount} ${taskCount === 1 ? "task" : "tasks"}`;

export const toSelectedIds = <TId extends number | string>(
  id: TId | null | undefined,
): TId[] => (id ? [id] : []);

export const buildNobodyOption = (assigned: boolean) =>
  ({ id: 0, displayName: "Nobody", assigned }) as IUser;

export const getAutoAssignName = (
  section: ISection | null,
  membersById: Map<IUser["id"], IUser>,
  agentsById: Map<IAgent["id"], IAgent>,
) => {
  if (section?.autoAssignAgentId) {
    return agentsById.get(section.autoAssignAgentId)?.displayName || "Agent";
  }
  if (!section?.autoAssignUserId) return "Nobody";
  const member = membersById.get(section.autoAssignUserId);
  return member?.displayName || member?.email || "Member";
};
