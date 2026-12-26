import type { Agent, Project, User } from "@prisma/client";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { isPlanLimitReachedError } from "@/lib/planLimits";
import create from "@/utils/controllers/tasks/create";
import generateRank from "@/utils/generateRank";
import prisma from "@/lib/prisma";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";

export const createFullScreenTaskAndReturn = async(projectId:ProjectId | Project["id"], userId:UserId | User["id"], projectIdentifier:number, title:string, currentUser:{id:UserId | User["id"]}, agentId?:AgentId | Agent["id"] | null)=>{
    try {

        const section = await prisma.section.findFirst({
            select:{ id: true, section_title: true },
            where:{
                AND:[
                    {
                        visibility:true,
                    },
                    {
                        deleted:false,
                    }
                ],

                projectId
            },
            orderBy:{
                ranking:"asc"
            }
        })
        console.log("🚀 ~ createFullScreenTaskAndReturn ~ section:", section)
        if (!section) throw "No section"

        const task = await prisma.task.findFirst({
            select:{ id: true, ranking: true },
            where:{
                sectionId:section.id,
                projectId
            },
            orderBy:{
                ranking:"asc"
            },

        })
        const ranking = generateRank(undefined, task?task.ranking:undefined)
        await logPersonal(userId, "createFullScreenTaskAndReturn task", { taskId: task?.id ?? null }, task)
        const response = await create({
            title,
            description:"",
            section:section.section_title,
            userId,
            ranking:ranking!,
            projectId,
            sectionId:section.id,
            currentUser,
            agentId,
        })
        if (isPlanLimitReachedError(response.json)) throw response.json;
        if (response.status !== 200) {
            return {message:(response.json as {message:string}).message, error:true, status:response.status}
        }
        const createdTask = response.json as {id:number}
        const newTask = await prisma.task.findUnique({
            where:{id:createdTask.id},
            include:{project:true, description_:true},
            relationLoadStrategy:"join"
        })
        if (!newTask) throw "Task was not created"

        return {message:"Created a new task", newTask, error:false}

    } catch (error) {
        if (isPlanLimitReachedError(error)) throw error;
        console.log("🚀 ~ createFullScreenTaskAndReturn ~ error:", error)
        return {message:"The project must have at least one section before creating a task", error:true}
    }


}
