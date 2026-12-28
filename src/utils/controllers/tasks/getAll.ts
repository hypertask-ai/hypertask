import { stripForeignTaskRelations } from "@/lib/tasks/sameBoardRelations";
import {  PrismaClient } from "@prisma/client";

import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import type { UserId } from "@/lib/ids";


const tasksGetAll = async (
    projectId:number|string|string[],
    userId:number|string|string[],
    contract: "legacy" | "compact" = "legacy"
) => {

        try {

            const projectIdNum = Array.isArray(projectId) ? NaN : Number(projectId)
            const userIdNum = Array.isArray(userId) ? NaN : Number(userId)
            if (
                !Number.isInteger(projectIdNum) ||
                projectIdNum < 1 ||
                !Number.isInteger(userIdNum) ||
                userIdNum < 1
            ) {
                return({
                    status:200,
                    json:[]
                })
            }

            const tasks = await prisma.task.findMany({
                relationLoadStrategy: "join",
                where: {
                    projectId: projectIdNum,
                    status: 'Normal',
                    project: getProjectWhere(userIdNum),
                },
                select: {
                    id: true,
                    title: true,
                    uniqueIndex: true,
                    ranking: true,
                    userId: true,
                    projectId: true,
                    section: true,
                    sectionId:true,
                    createdAt: true,
                    sectionChangedAt: true,
                    lastCommentAt: true,
                    assignees: {
                        where: {
                            OR: [
                                { agentId: null },
                                {
                                    agent: boardAgentVisibilityWhere(userIdNum as UserId),
                                },
                            ],
                        },
                        select: {
                            user: true
                        }
                    },
                    comments: {
                        select: {
                            id: true,
                            notifications: {
                                select: { id: true },
                                where: {
                                    seen: false,
                                    userId: userIdNum,
                                }
                            }
                        }
                    },
                    subTasks: {
                        where:{
                            status:{
                                not: "Deleted"
                            }
                        },
                        orderBy:{
                            createdAt:'asc'
                        },
                        ...(contract === "compact" ? {
                            select: {
                                id: true,
                                uniqueIndex: true,
                                ticketNumber: true,
                                title: true,
                                status: true,
                                projectId: true,
                                sectionId: true,
                                createdAt: true,
                            }
                        } : {})
                    },
                    parentTask: contract === "compact" ? {
                        select: {
                            id: true,
                            uniqueIndex: true,
                            ticketNumber: true,
                            title: true,
                            status: true,
                            projectId: true,
                            sectionId: true,
                            subTasks: {
                                where: { status: { not: "Deleted" } },
                                select: {
                                    id: true,
                                    uniqueIndex: true,
                                    ticketNumber: true,
                                    title: true,
                                    status: true,
                                    projectId: true,
                                    sectionId: true,
                                }
                            }
                        }
                    } : {
                        include:{
                            subTasks:{where:{status:{not:"Deleted"}}},
                        }
                    },
  
                },
                orderBy: {
                    ranking: 'asc'
                }
            })
            return({
                status:200,
                json:tasks.map(stripForeignTaskRelations)
            })
        } catch (error) {
            console.log(error);
            return({
                status:200,
                json:[]
            })
        }
   
};

export default tasksGetAll;
