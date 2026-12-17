import type { IBlockingTask } from "@/models/model";

import prisma from "@/lib/prisma";
import { doneColumnTitles, isDoneByName } from "@/lib/doneColumns";
import {
  openBlockingTasks,
  type BlockingTaskRelation,
} from "@/lib/blockingTasks";
import { loadDoneTitlesByProject } from "@/utils/controllers/notifications/inboxZero";

export type TaskWithBlockingRelations = {
  relatedFromTasks: BlockingTaskRelation[];
};

export type PreloadedSectionsByProject = ReadonlyMap<
  number,
  ReadonlyArray<{ section_title: string; isDone?: boolean | null }>
>;

export const attachOpenBlockingTasks = async <T extends TaskWithBlockingRelations>(
  tasks: T[],
  preloadedSectionsByProject?: PreloadedSectionsByProject,
): Promise<Array<Omit<T, "relatedFromTasks"> & { blockingTasks: IBlockingTask[] }>> => {
  const blockerProjectIds = [
    ...new Set(
      tasks.flatMap((task) =>
        (task.relatedFromTasks ?? []).map(({ targetTask }) => targetTask.projectId),
      ),
    ),
  ];
  const doneTitlesByProject = new Map<number, Set<string>>();
  const missingProjectIds: number[] = [];
  for (const projectId of blockerProjectIds) {
    const preloadedSections = preloadedSectionsByProject?.get(projectId);
    if (preloadedSections !== undefined) {
      doneTitlesByProject.set(
        projectId,
        doneColumnTitles([...preloadedSections], isDoneByName),
      );
    } else {
      missingProjectIds.push(projectId);
    }
  }
  if (missingProjectIds.length > 0) {
    const loaded = await loadDoneTitlesByProject(
      missingProjectIds,
      isDoneByName,
      prisma,
    );
    for (const [projectId, titles] of loaded) {
      doneTitlesByProject.set(projectId, titles);
    }
  }

  return tasks.map(({ relatedFromTasks = [], ...task }) => ({
    ...task,
    blockingTasks: openBlockingTasks(relatedFromTasks, doneTitlesByProject),
  }));
};
