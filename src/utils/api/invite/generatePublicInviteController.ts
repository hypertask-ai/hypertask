import { processAnalyticsIntentSoon } from "@/lib/telemetry/analyticsIntents";
import { enqueueInviteSent, type Invitation } from "@/lib/telemetry/inviteAnalytics";
import prisma from "@/lib/prisma"
import { generateInviteLink, setViewSlug } from "@/pages/api/invite/createInviteLink"
import { getProjectViewInclude } from "@/utils/controllers/projects/getAll"
import { getViewFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions"
import { unverifiedEmailAccount } from "@/lib/auth/unverifiedEmailAccount"
import type { UserId } from "@/lib/ids"

export const getInviteFromProjectId = async(projectId:number, userId: number, options?: { emailVerified?: boolean })=>{
        if (options?.emailVerified !== true && (await unverifiedEmailAccount(userId as UserId)) !== "allowed") return
        const [project, invite] = await Promise.all([
            prisma.project.findUnique({
                where:{
                    id:projectId
                },
                include:{
                    project_view:getProjectViewInclude({currentUserId: userId}),
                },
                relationLoadStrategy: "join",
            }),
            prisma.invite.findFirst({
                where:{
                    projectId,
                    uses:{
                        lte:0
                    },
                    emails:undefined,
                    key:"public",
                    expired:false
                },
                include:{project:{select:{name:true}}},
                relationLoadStrategy: "join",
            }),
        ])
        if (!project) return 
    console.log("🚀 ~ invite:", invite)
    

    const activeView = getViewFromProject(project)
    let viewSlug: string | undefined;
    viewSlug = setViewSlug(activeView)
    if (invite) return {inviteLink:await generateInviteLink(invite.id, projectId, invite.project.name, viewSlug, userId), amountUsed:(invite.uses*-1)-1}

    const { newInvite, analyticsKey } = await prisma.$transaction(async (tx) => {
        const newInvite = await tx.invite.create({
            data:{
                key:"public",
                projectId,
                uses:-1,
                expired:false,
                userId:project?.ownerId
            },
            include:{project:{select:{name:true}}},
            relationLoadStrategy: "join",
        })
        const analyticsKey = await enqueueInviteSent(tx, newInvite as typeof newInvite & Invitation, "link", userId);
        return { newInvite, analyticsKey };
    });
    processAnalyticsIntentSoon(analyticsKey);
    return {inviteLink:await generateInviteLink(newInvite.id, projectId, newInvite.project.name, viewSlug, userId), amountUsed:(newInvite.uses*-1)-1}

}