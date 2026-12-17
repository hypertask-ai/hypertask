import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";

export async function findPrefixAliasTasks(
  ticketNumber: string,
  projectAccess: Prisma.ProjectWhereInput,
  projectId?: number | null,
) {
  const match = /^(.+)-(\d+)$/.exec(ticketNumber.trim());
  if (!match) return [];
  const uniqueIndex = Number(match[2]);
  if (!Number.isSafeInteger(uniqueIndex) || uniqueIndex <= 0) return [];
  const aliases = await prisma.projectPrefixAlias.findMany({
    where: {
      prefix: { equals: match[1].toUpperCase(), mode: "insensitive" },
      ...(projectId ? { projectId } : {}),
      project: { status: { not: "Deleted" } },
    },
    select: { projectId: true },
  });
  if (!aliases.length) return [];
  const identity = { projectId: { in: aliases.map((alias) => alias.projectId) }, uniqueIndex };
  const taskAccess: Prisma.TaskWhereInput = {
    status: { not: "Deleted" },
    project: { AND: [projectAccess, { status: { not: "Deleted" } }] },
  };
  const [tasks, moved] = await Promise.all([
    prisma.task.findMany({
      where: { ...identity, ...taskAccess },
      select: { id: true, projectId: true, uniqueIndex: true },
      orderBy: [{ projectId: "asc" }, { id: "asc" }],
      take: 2,
    }),
    prisma.taskNumberAlias.findMany({
      relationLoadStrategy: "join",
      where: { ...identity, task: taskAccess },
      select: { projectId: true, task: { select: { id: true, projectId: true, uniqueIndex: true } } },
      orderBy: [{ projectId: "asc" }, { id: "asc" }],
    }),
  ]);
  if (!moved.length) return tasks;
  const reused = await prisma.task.findMany({
    where: { ...identity, status: { not: "Deleted" } },
    select: { projectId: true },
  });
  const reusedProjectIds = new Set(reused.map((task) => task.projectId));
  const available = moved.filter((alias) => !reusedProjectIds.has(alias.projectId));
  return [...new Map([...tasks, ...available.map(alias => alias.task)].map(task => [task.id, task])).values()].slice(0, 2);
}
