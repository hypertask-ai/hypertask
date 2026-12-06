import type { ISection, ITask } from "@/models/model";

const getSectionCacheKey = (section: ISection) => section.sectionId ?? section.id;

const shallowEqualTask = (previousTask: ITask, nextTask: ITask) => {
  if (previousTask === nextTask) return true;

  const previousKeys = Object.keys(previousTask) as Array<keyof ITask>;
  const nextKeys = Object.keys(nextTask) as Array<keyof ITask>;
  if (previousKeys.length !== nextKeys.length) return false;

  return previousKeys.every((key) => Object.is(previousTask[key], nextTask[key]));
};

const shallowEqualSectionExceptItems = (
  previousSection: ISection,
  nextSection: ISection
) => {
  if (previousSection === nextSection) return true;

  const keys = new Set([
    ...Object.keys(previousSection),
    ...Object.keys(nextSection),
  ] as Array<keyof ISection>);

  for (const key of keys) {
    if (key === "items") continue;
    if (!Object.is(previousSection[key], nextSection[key])) return false;
  }

  return true;
};

export const reconcileTasks = (
  previousTasks?: ITask[] | null,
  nextTasks?: ITask[] | null
) => {
  const previousTaskList = previousTasks ?? [];
  const nextTaskList = nextTasks ?? [];
  const previousById = new Map<number, ITask>();
  previousTaskList.forEach((task) => {
    if (task) previousById.set(task.id, task);
  });

  let changed = previousTaskList.length !== nextTaskList.length;
  const reconciledTasks = nextTaskList.map((nextTask, index) => {
    const previousTask = previousById.get(nextTask.id);
    if (previousTask && shallowEqualTask(previousTask, nextTask)) {
      if (previousTaskList[index] !== previousTask) changed = true;
      return previousTask;
    }

    if (previousTaskList[index] !== nextTask) changed = true;
    return nextTask;
  });

  return changed ? reconciledTasks : previousTaskList;
};

export const reconcileSections = (
  previousSections?: ISection[] | null,
  nextSections?: ISection[] | null
) => {
  const previousSectionList = previousSections ?? [];
  const nextSectionList = nextSections ?? [];
  const previousByKey = new Map<number, ISection>();
  previousSectionList.forEach((section) => {
    const key = getSectionCacheKey(section);
    if (key !== undefined) previousByKey.set(key, section);
  });

  let changed = previousSectionList.length !== nextSectionList.length;
  const reconciledSections = nextSectionList.map((nextSection, index) => {
    const sectionKey = getSectionCacheKey(nextSection);
    const previousSection =
      sectionKey !== undefined ? previousByKey.get(sectionKey) : undefined;

    if (!previousSection) {
      if (previousSectionList[index] !== nextSection) changed = true;
      return nextSection;
    }

    const items = reconcileTasks(previousSection.items, nextSection.items);
    const shouldReuseSection =
      items === previousSection.items &&
      shallowEqualSectionExceptItems(previousSection, nextSection);

    if (shouldReuseSection) {
      if (previousSectionList[index] !== previousSection) changed = true;
      return previousSection;
    }

    changed = true;
    return { ...nextSection, items };
  });

  return changed ? reconciledSections : previousSectionList;
};
