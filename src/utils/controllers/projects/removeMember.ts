
import { stripe } from "@/lib/subscription";

import prisma from "@/lib/prisma";
import isProjectAdmin from "./isProjectAdmin";


const membersRemove = async (userId:number, projectId:number, actingUserId:number) => {
        try {
            if (!userId || !projectId || !actingUserId) {
                return({status:400,  json:{message:"Missing required information"}})
            }
            if (!(await isProjectAdmin(actingUserId, projectId))) {
                return({status:401, json:{message:"Only Board owner or admin can remove members"}})
            }
            const userPromise = prisma.user.findUnique({
                where: { id: userId },
                select: { id: true },
            })
            const projectPromise = prisma.project.findUnique({
                where: { id: projectId },
                select: { ownerId: true },
            })
            const [user, project] = await Promise.all([userPromise, projectPromise])
            if (!user) {
                return({status:400, json:{message:"User not found"}})
            }

            if (!project) {
                return({status:400, json:{ message:"Project not valid"}})
            }

            if(project.ownerId === userId) {
                return({status:400, json:{ message:"Cannot remove project owner"}})
            }
            const memberPromise = prisma.member.findFirst({
                where: { userId, projectId, agentId: null },
                select: { id: true },
            })
            const memberAgentsPromise = prisma.member.findMany({
                where: { userId, projectId, agentId: { not: null } },
                select: { id: true },
            })
            const [member, memberAgents] = await Promise.all([memberPromise, memberAgentsPromise])

            for (const agent of memberAgents) {
                await prisma.member.delete({
                    where:{
                        id:agent.id
                    }
                })
            }

            if (member) {
                await prisma.member.delete({
                    where:{
                        id:member.id,
                    }
                })
            }

            return({status:200, json:["Success"]})
        } catch (error) {
            console.log(error);
            return({status:400, json:{message:JSON.stringify(error)}})
        }

};

export default membersRemove;
