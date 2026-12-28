

import prisma from "@/lib/prisma";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";
import { publicAgentSelect } from "@/lib/agents/publicAgent";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import type { UserId } from "@/lib/ids";


const membersGetAll = async (projectId:string|string[], user: { id: number },teamMembers?:any, teamId_?:string|string[]) => {
        try {
            const projectIdNum = parseInt(projectId as string);
            const [members, boardAgentMembers, invites, team, project] = await Promise.all([
                prisma.member.findMany({
                    where: {
                        projectId: projectIdNum,
                        agentId: null,
                    },
                    include: {
                        user: true,
                    },
                    relationLoadStrategy: "join",
                }),
                prisma.member.findMany({
                    where: {
                        projectId: projectIdNum,
                        agentId: { not: null },
                        agent: {
                            revokedAt: null,
                            archivedAt: null,
                            ...boardAgentVisibilityWhere(user.id as UserId),
                        },
                    },
                    include: {
                        agent: { select: publicAgentSelect },
                    },
                    relationLoadStrategy: "join",
                }),
                prisma.invite.findMany({
                    where:{
                        projectId:projectIdNum,
                        expired:false,

                    },

                    orderBy:{
                        invitedAt:"desc"
                    },

                }),
                teamMembers && teamId_ ? prisma.team.findUnique({where:{id:teamId_ as string}, include:{
                    googleAccount:true
                }, relationLoadStrategy: "join"}) : Promise.resolve(null),
                teamMembers && teamId_ ? prisma.project.findUnique({where:{
                    id: projectIdNum,
                }, select: { ownerId: true }}) : Promise.resolve(null),
            ])
            const boardAgents = boardAgentMembers
                .filter((m) => m.agent != null)
                .map((m) => m.agent!)
            await logPersonal(user.id, "membersGetAll members", { count: members.length, memberIds: members.map((member) => member.id), userIds: members.map((member) => member.userId), }, members)
            let team_members:any[]=[];
            if (teamMembers && teamId_){
                console.log("🚀 ~ membersGetAll ~ project:", project)
                const [teamOwner, teamMemberRows] = await Promise.all([
                    prisma.user.findUnique({where:{id:team?.googleAccount.userId}}),
                    prisma.member_Team.findMany({
                        where:{
                            teamId:teamId_ as string,
                            AND:[
                                {
                                    userId:{
                                        notIn:members.map(m=>m.userId)
                                    }

                                },
                                {
                                    userId:{not:project?.ownerId}
                                },
                                {
                                    userId:{not:user.id}
                                },
                                {
                                    user:{
                                        email:{notIn:invites.flatMap(i=>i.emails)}
                                    }
                                },
                                {

                                }
                            ]
                        },
                        include:{
                            user:true,
                        },
                        relationLoadStrategy: "join",
                    }),
                ])
                team_members = teamMemberRows
                await logPersonal(user.id, "membersGetAll teamOwner", { userId: teamOwner?.id ?? null }, teamOwner)
                await logPersonal(user.id, "membersGetAll team_members", { count: team_members.length, memberIds: team_members.map((member) => member.id), }, team_members)

                console.log("🚀 ~ membersGetAll ~ project?.ownerId!==teamOwner.id:", project?.ownerId)
                if (teamOwner&&teamOwner?.id !== user.id && !members.map(m=>m.userId).includes(teamOwner?.id) && project?.ownerId!==teamOwner.id ) {
                    team_members.push({ id: -1, user: teamOwner });
                    await logPersonal(user.id, "membersGetAll team_members", { count: team_members.length, memberIds: team_members.map((member) => member.id), }, team_members)
                   }

            }

const allEmails: string[] = invites.reduce<string[]>((emails, invite) => {
    invite.emails.forEach((email) => {
      if (!emails.includes(email)) {
        emails.push(email);
      }
    });
    return emails;
  }, []);
  console.log("🚀 ~ file: getAll.ts:42 ~ membersGetAll ~ allEmails:", allEmails)
  
  const finalUniqueEmails = allEmails.filter((email) => {
    const isEmailInMembers = members.some(
      (member) => member.user.email === email
    );
    return !isEmailInMembers;
  });
    
    console.log("🚀 ~ file: getAll.ts:34 ~ membersGetAll ~ uniqueEmails:", finalUniqueEmails)

            return({
                status:200,
                json:{
                    members:members,
                    boardAgents,
                    emailsInvited:finalUniqueEmails,
                    teamMembers:team_members
                }
            })
        } catch (error) {
            console.log(error);
            return({
                status:500,
                error:error
            })
        }

};

export default membersGetAll;
