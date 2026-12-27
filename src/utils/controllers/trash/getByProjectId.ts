import prisma from "@/lib/prisma";
import { anyStatus } from "@/lib/db/softDeleteReads";
import { parsePositiveInt } from "@/lib/parsePositiveInt";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

const getTrashByProjectId = async ({ projectId, userId }: { projectId: number; userId: number }) => {
    if (!parsePositiveInt(projectId) || !parsePositiveInt(userId)) return null;

    const project = await prisma.project.findFirst({
        relationLoadStrategy: "join",
        where: {
            id: projectId,
            ...projectContentAccessWhere(userId),
            ...anyStatus,
        },
        include: {
            tasks: {
                where: {
                    deletedAt: { not: null },
                },
                select: {
                    id: true,
                    title: true,
                    ticketNumber: true,
                    dueDate: true,
                    permanentlyDeleteAt: true,
                    deletedAt: true,
                    status: true,
                    projectId: true,
                    priority: true,
                    estimate: true,
                    user: {
                        select: {
                            id: true,
                            displayName: true,
                            email: true,
                        },
                    },
                },
                orderBy: {
                    deletedAt: "desc",
                }
            }
        },
    });

    if (!project || project.status === "Deleted") return null;

    return { ...project, tasks: project.tasks.filter((task) => task.status === "Deleted") };
};

export default getTrashByProjectId;
