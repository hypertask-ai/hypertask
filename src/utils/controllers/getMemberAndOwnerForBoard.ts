import prisma from "@/lib/prisma"

const getMemberAndOwner = async(projectId:number):Promise<any>=>{
    try {
        const project = await prisma.project.findUnique({
            where:{id:projectId},
            relationLoadStrategy: "join",
            select:{
                ownerId:true,
                members:{
                    where: { agentId: null },
                    select:{
                        userId:true
                    }
                }
            }
        })
        if (!project) throw "Project doesnt exist"
        const memberIds = project.members.map(x=>x.userId)
        const allusers = [project.ownerId, ...memberIds]
        return allusers
    } catch (error) {
        return "something went wrong"
    }
}

export default getMemberAndOwner;