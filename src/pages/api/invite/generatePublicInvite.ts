import { processAnalyticsIntentSoon } from "@/lib/telemetry/analyticsIntents";
import { enqueueInviteSent, type Invitation } from "@/lib/telemetry/inviteAnalytics";

import type { NextApiRequest, NextApiResponse } from 'next'
import prisma from "@/lib/prisma";
import { generateInviteLink, setViewSlug } from './createInviteLink';
import { getInviteFromProjectId } from '@/utils/api/invite/generatePublicInviteController';
import { getProjectViewInclude } from '@/utils/controllers/projects/getAll';
import { getViewFromProject } from '@/utils/helperFunctions/Views/ViewsHelperFunctions';
import { getSessionUser } from '@/lib/auth/getSessionUser';
import { projectContentAccessWhere } from '@/utils/controllers/projects/getAllIncludes';
import getMemberAndOwner from '@/utils/controllers/getMemberAndOwnerForBoard';
import { unverifiedEmailAccount } from '@/lib/auth/unverifiedEmailAccount';
import type { UserId } from '@/lib/ids';



export default  async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
 
  try {
    if (req.method==="GET"){
        const session = await getSessionUser(new Headers(req.headers as Record<string, string>))
        if (!session) return res.status(401).json({message:"Unauthorized"})

        const {projectId:projectIdFromParam} = req.query
        const projectId = parseInt(projectIdFromParam as string)
        if (!projectId) return res.status(400).json({message:"Missing required information"})
        if ((await unverifiedEmailAccount(session.userId as UserId)) !== "allowed") return res.status(403).json({ message: "Please confirm your email before inviting people." });
        const project = await prisma.project.findFirst({
            where:{
                id:projectId,
                ...((session.agentId || session.teamScope) ? projectContentAccessWhere(session.userId, session.agentId, session.teamScope) : {})
            },
            select:{
                id:true
            }
        })
        if (!projectId || !project) return res.status(400).json({message:"Missing required information"})
        const allowed = await getMemberAndOwner(projectId)
        if (!Array.isArray(allowed) || !allowed.includes(session.userId)) return res.status(403).json({message:"Forbidden"})
        const response = await getInviteFromProjectId(projectId, session.userId, { emailVerified: true })
        if (!response) throw "Error"
        else return res.status(200).json(response)
    }
    else if (req.method==="POST"){
        const session = await getSessionUser(new Headers(req.headers as Record<string, string>))
        if (!session) return res.status(401).json({message:"Unauthorized"})

        const {projectId} = req.body
        if (!projectId) return res.status(400).json({message:"Missing required information"})
        if ((await unverifiedEmailAccount(session.userId as UserId)) !== "allowed") return res.status(403).json({ message: "Please confirm your email before inviting people." });
        const project = await prisma.project.findFirst({
            where:{
                id:projectId,
                status:"Normal",
                ...((session.agentId || session.teamScope) ? projectContentAccessWhere(session.userId, session.agentId, session.teamScope) : {})
            },
            include:{
                project_view:getProjectViewInclude({currentUserId: session.userId}),
            },
            relationLoadStrategy: "join",
        })
        if (!projectId || !project) return res.status(400).json({message:"Missing required information"})
        const allowed = await getMemberAndOwner(projectId)
        if (!Array.isArray(allowed) || !allowed.includes(session.userId)) return res.status(403).json({message:"Forbidden"})
        const { newInvite, analyticsKey } = await prisma.$transaction(async (tx) => {
            await tx.invite.updateMany({
                where:{
                    projectId:project.id,
                    key:"public",
                    expired:false
                },
                data:{
                    uses:0,
                    expired:true,
                    expiresAt:new Date()
                }
            })
            const newInvite = await tx.invite.create({
                data:{
                    projectId:project.id,
                    uses:-1,
                    expired:false,
                    userId:project.ownerId,
                    key:"public"
                },
                include:{project:{select:{name:true}}},
                relationLoadStrategy: "join",
            })
            const analyticsKey = await enqueueInviteSent(tx, newInvite as typeof newInvite & Invitation, "link", session.userId);
            return { newInvite, analyticsKey };
        });
        processAnalyticsIntentSoon(analyticsKey);
        const activeView = getViewFromProject(project)
        let viewSlug: string | undefined;
        viewSlug = setViewSlug(activeView)
        return res.status(200).json({inviteLink:await generateInviteLink(newInvite.id, projectId, newInvite.project.name, viewSlug, session.userId), amountUsed:(newInvite.uses*-1)-1})
    }

    return res.status(200).json({})
  } catch (error) {
      console.error("[invite/generatePublicInvite] request failed")
      return res.status(500).json(error)
  }
}
