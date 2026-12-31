import type { ProjectId, UserId } from "@/lib/ids";
import { processAnalyticsIntentSoon } from "@/lib/telemetry/analyticsIntents";
import { enqueueMemberJoined } from "@/lib/telemetry/inviteAnalytics";
import { LogType, Prisma, PrismaClient, Status } from "@prisma/client";
import { CreateLogInput } from "@/models/model";
import createLog from "../logs/createLog";

import prisma from "@/lib/prisma";
import { withTeamSeatBillingLock } from "@/lib/seatBillingLock";
import { ensureTeamMembership } from "@/lib/teamMembership";
import { updateTrial } from "./updateTrial";
import { mutateAndSyncSeatBilling, type SeatBillingMutation } from "@/lib/syncSeatBilling";
import { HTPR_10125_ATOMIC_BOARD_JOIN_FLAG, isFeatureEnabled } from "@/lib/flags";

type AtomicJoinOutcome =
  | { kind: "already" | "expired" | "invalid" }
  | {
      kind: "joined";
      member: Prisma.MemberGetPayload<{
        include: { user: true; project: { include: { team: true } } };
      }>;
      analyticsKey: string;
      addedTeamSeat: boolean;
      teamMemberDisplayName?: string;
    };


function settledValue<T>(result: PromiseSettledResult<T>): T {
    if (result.status === "rejected") throw result.reason;
    return result.value;
}

const membersInvite = async (userId:number, projectId:number, inviteKey?:string) => {
        try {
            if (!userId || !projectId) {
                return({status:400,  json:{message:"Missing required information"}})
            }
            const [userResult, projectResult, memberResult, inviteResult] = await Promise.allSettled([
            (async () => prisma.user.findUnique({
                where: {
                    id: userId
                },
                select: { email: true }
            }))(),
            (async () => prisma.project.findFirst({
                relationLoadStrategy: "join",
                where: {
                    id: projectId,
                    status:"Normal"
                    
                },
                include:{
                    team:{
                        include:{
                            googleAccount:true,
                            subscriptionPlan:{
                                where:{
                                    subscriptionStatus:{not:"Expired"}
                                }
                            }
                        }
                    }
                }
            }))(),
            (async () => prisma.member.findFirst({
                relationLoadStrategy: "join",
                where: {
                    userId: userId,
                    projectId: projectId,
                    agentId: null
                },
                include:{
                    user:true
                }
            }))(),
            (async () => inviteKey ? prisma.invite.findFirst({
                relationLoadStrategy: "join",
                where:{
                    id:inviteKey,
                    expired:false
                },
                include:{
                    project:{
                        include:{
                            team:true
                        }
                    },
                    invitedBy: true
                },
            }) : null)(),
            ])
            const user = settledValue(userResult);
            if (!user) {
                return({status:400, json:{message:"User not found"}})
            }
            const project = settledValue(projectResult);
            if (!project)  return({status:400, json:{ message:"Project not valid"}})
            

            if(project.ownerId === userId ) return({status:400, json:{ message:"Cannot invite project owner"}})
            let trialStatus: boolean = false;
            let member = settledValue(memberResult);
            if (member) return({status:101, json:[]})


            console.log("🚀 ~ membersInvite ~ inviteKey:", inviteKey)
            if (inviteKey){
                const fetchedInvite = settledValue(inviteResult);
                console.log("🚀 ~ file: invite.ts:62 ~ membersInvite ~ fetchedInvite:", fetchedInvite)
                
                if (!fetchedInvite||fetchedInvite?.expired===true){
                    console.log("🚀 invite might be expired")
                    return({status:101, json:[]})

                }

                if (fetchedInvite.projectId !== Number(projectId)
                    || (fetchedInvite.expiresAt && fetchedInvite.expiresAt <= new Date())) {
                    return({status:403, json:{message:"Invite not valid for this board"}})
                }


                const ownsTheTeamLookup = (async () => project.team?.googleAccount ? project.team : prisma.team.findUnique({
                    relationLoadStrategy: "join",
                    where:{
                        id:project.team?.id,
                    },
                    include:{
                        googleAccount:true
                    }
                }))();
                const [member_teamResult, ownsTheTeamResult, atomicJoinResult] = await Promise.allSettled([
                    (async () => prisma.member_Team.findFirst({
                        where:{
                            userId:userId,
                            teamId:project.team?.id,
                            status:"Accepted",
                        },
                        select: { id: true }
                    }))(),
                    ownsTheTeamLookup,
                    (async () => isFeatureEnabled(HTPR_10125_ATOMIC_BOARD_JOIN_FLAG, (await ownsTheTeamLookup)?.googleAccount?.userId ?? project.ownerId))(),
                ]);
                const member_teamCheck = settledValue(member_teamResult);
                const ownsTheTeam = settledValue(ownsTheTeamResult);
                console.log("🚀 ~ membersInvite ~ ownsTheTeam:", ownsTheTeam)
                console.log("🚀 ~ file: invite.ts:100 ~ membersInvite ~ member_teamCheck:", member_teamCheck)

                const atomicJoin = settledValue(atomicJoinResult);

                if (atomicJoin && project.teamId && project.team) {
                    const teamId = project.teamId;
                    const team = project.team;
                    const { value: outcome } = await mutateAndSyncSeatBilling<AtomicJoinOutcome>(teamId, async (assertHeld) => {
                        assertHeld();
                        return prisma.$transaction<SeatBillingMutation<AtomicJoinOutcome>>(async (tx) => {
                            assertHeld();
                            const [alreadyMemberResult, currentInviteResult] = await Promise.allSettled([
                                (async () => tx.member.findFirst({
                                    where: { projectId, userId, agentId: null },
                                    select: { id: true }
                                }))(),
                                (async () => tx.invite.findFirst({
                                    where: { id: fetchedInvite.id, projectId: Number(projectId) }
                                }))(),
                            ]);
                            const alreadyMember = settledValue(alreadyMemberResult);
                            if (alreadyMember || project.ownerId === userId) {
                                return { value: { kind: "already" as const }, sync: false };
                            }

                            const currentInvite = settledValue(currentInviteResult);
                            if (!currentInvite || currentInvite.expired || currentInvite.uses === 0) {
                                return { value: { kind: "expired" as const }, sync: false };
                            }
                            if (currentInvite.expiresAt && currentInvite.expiresAt <= new Date()) {
                                return { value: { kind: "invalid" as const }, sync: false };
                            }

                            const claimed = currentInvite.uses > 0
                                ? await tx.invite.updateMany({
                                    where: { id: currentInvite.id, expired: false, uses: currentInvite.uses },
                                    data: {
                                        uses: currentInvite.uses - 1,
                                        expired: currentInvite.uses === 1,
                                        emails: { push: user.email }
                                    }
                                })
                                : await tx.invite.updateMany({
                                    where: { id: currentInvite.id, expired: false },
                                    data: {
                                        uses: { decrement: 1 },
                                        emails: { push: user.email }
                                    }
                                });
                            if (claimed.count === 0) {
                                return { value: { kind: "expired" as const }, sync: false };
                            }

                            const isTeamOwner = ownsTheTeam?.googleAccount?.userId === userId;
                            let addedTeamSeat = false;
                            let teamMemberDisplayName: string | undefined;
                            if (!isTeamOwner) {
                                const existingTeamMember = await tx.member_Team.findFirst({
                                    where: { userId, teamId, status: "Accepted" }
                                });
                                if (!existingTeamMember) {
                                    const { member: member_team, created } = await ensureTeamMembership({
                                        teamId,
                                        userId,
                                        googleAccountId: team.googleAccountId,
                                    } as Parameters<typeof ensureTeamMembership>[0], tx.member_Team as unknown as Parameters<typeof ensureTeamMembership>[1]);
                                    if (created) {
                                        addedTeamSeat = true;
                                        teamMemberDisplayName = member_team?.user?.displayName ?? undefined;
                                        await tx.team.updateMany({
                                            where: { id: teamId },
                                            data: { totalSeats: { increment: 1 } }
                                        });
                                    }
                                }
                                const acceptedTeamMember = await tx.member_Team.findUnique({
                                    where: { userId_teamId: { userId, teamId } },
                                    select: { status: true }
                                });
                                if (acceptedTeamMember?.status !== "Accepted") {
                                    throw new Error("team_membership_not_accepted");
                                }
                            }

                            await tx.notification.updateMany({
                                where: {
                                    notification_invite: {
                                        inviteId: fetchedInvite.id
                                    }
                                },
                                data: { seen: true }
                            });

                            const createdMember = await tx.member.create({
                                relationLoadStrategy: "join",
                                data: { userId, projectId },
                                include: {
                                    user: true,
                                    project: { include: { team: true } }
                                }
                            });
                            const analyticsKey = await enqueueMemberJoined(tx, createdMember.id, userId as UserId, projectId as ProjectId, fetchedInvite.id, fetchedInvite.userId);
                            assertHeld();
                            return {
                                value: {
                                    kind: "joined" as const,
                                    member: createdMember,
                                    analyticsKey,
                                    addedTeamSeat,
                                    teamMemberDisplayName
                                },
                                sync: Boolean(addedTeamSeat && team.stripe_customer_id)
                            };
                        });
                    });

                    if (outcome.kind === "invalid") {
                        return({status:403, json:{message:"Invite not valid for this board"}})
                    }
                    if (outcome.kind !== "joined") {
                        return({status:101, json:[]})
                    }

                    member = outcome.member;
                    processAnalyticsIntentSoon(outcome.analyticsKey);

                    if ((team.subscriptionPlan?.length ?? 0) > 0) {
                        try {
                            await updateTrial(userId);
                            trialStatus = true;
                        } catch (error) {
                            console.error("[membersInvite] failed to update trial after join:", error);
                        }
                    }

                    if (outcome.addedTeamSeat) {
                        createLog({
                            log:`${outcome.teamMemberDisplayName} joined Team "${team.title}"`,
                            type:LogType.Team,
                            status:Status.Normal,
                            LoggedById:userId
                        })
                    }
                    createLog({
                        log:`${member?.user?.displayName} accepted an invitation for "${project.title}"`,
                        type:LogType.Invite,
                        status:Status.Normal,
                        LoggedById:userId
                    })

                    return({status:200, json:{member, trialStatus}})
                }

                var PaymentResponse: "Awaiting" | "FREE" | "OK"  = "Awaiting";
                
                if (project.teamId && project.team?.stripe_customer_id && !member_teamCheck && ownsTheTeam?.googleAccount.userId!==userId){
                    console.log("🚀 ~ membersInvite ~ project.team.subscriptionPlan:", project.team.subscriptionPlan)
                    const teamId = project.teamId;
                    const team = project.team;
                    PaymentResponse = project.team.subscriptionPlan.length===0 ? "FREE" : "OK"
                    
                    if (PaymentResponse==="OK" || PaymentResponse ==="FREE"){
                        await mutateAndSyncSeatBilling(teamId, async (assertHeld) => {
                          assertHeld();
                          const { member: member_team, created } = await ensureTeamMembership({
                                teamId,
                                userId:userId,
                                googleAccountId:team.googleAccountId,
                          } as Parameters<typeof ensureTeamMembership>[0])

                          if (!created) return { value: undefined, sync: false };
                        let createLogBody:CreateLogInput = {
                            log:`${member_team?.user.displayName} joined Team "${team.title}"`,
                            type:LogType.Team,
                            status:Status.Normal,
                            LoggedById:userId
                          }
                          createLog(createLogBody)
                          
                        console.log("creating a team member")
                        
                       assertHeld();
                       const updatedTeam= await prisma.team.update({
                            where:{
                                id:teamId,
                            },
                            data:{
                                totalSeats:{
                                    increment:1
                                }
                            }
                        })
                        let createLogBody2:CreateLogInput = {
                            log:`Team "${updatedTeam.title}" has now ${updatedTeam.totalSeats} active team members `,
                            type:LogType.Team,
                            status:Status.Normal,
                            LoggedById:userId
                          }
                          createLog(createLogBody2)

                       console.log("🚀 ~ file: invite.ts:144 ~ membersInvite ~ updatedTeam:", updatedTeam)

                        
    
                          return { value: undefined, sync: true };
                        })
                    }

                }


                if (project.teamId && (member_teamCheck || PaymentResponse==="OK" || PaymentResponse==="FREE" ||ownsTheTeam)){
                    await withTeamSeatBillingLock(project.teamId, async (assertHeld) => {
                    assertHeld();
                    const acceptedTeamMember = await prisma.member_Team.findUnique({
                        where:{ userId_teamId:{ userId, teamId:project.teamId! } },
                        select:{ status:true }
                    })
                    assertHeld();
                    if (acceptedTeamMember?.status !== "Accepted") return;
                    
                    
                    const [alreadyMemberResult, ownerResult] = await Promise.allSettled([
                    (async () => prisma.member.findFirst({
                        where:{
                            projectId,
                            userId,
                            agentId: null
                        },
                        select: { id: true }
                    }))(),
                    (async () => prisma.project.findMany({
                        where:{
                            AND:[
                                {
                                    id:projectId
                                },
                                {
                                    ownerId:userId
                                }
                            ]
                        },
                        select: { id: true }
                    }))(),
                    ])
                    const alreadyMember = settledValue(alreadyMemberResult);
                    const owner = settledValue(ownerResult);
                    console.log("🚀 ~ membersInvite ~ owner:", owner)
                    if (!alreadyMember && owner.length===0){
                        assertHeld();
                        await prisma.invite.update({
                            where: {
                              id: fetchedInvite?.id
                            },
                            data: {
                                
                              uses: {
                                decrement: 1
                              },
                              expired:fetchedInvite?.uses===1?true:false,
                              emails:{
                                push: user.email
                              }        
                            },
                            
                          });
                        assertHeld();
                        const [, doubleCheck] = await Promise.all([
                            prisma.notification.updateMany({
                                where: { notification_invite: { inviteId: fetchedInvite?.id } },
                                data: { seen: true }
                            }),
                            prisma.member.findFirst({
                                where: { projectId, userId, agentId: null },
                                select: { id: true }
                            }),
                        ])
                        if (!doubleCheck){
                            assertHeld();
                            const joined = await prisma.$transaction(async (tx) => {
                                assertHeld();
                                const member = await tx.member.create({
                                    relationLoadStrategy: "join",
                                    data: {
                                        userId: userId,
                                        projectId: projectId
                                    },
                                    include:{
                                        user:true,
                                        project:{
                                            include:{
                                                team:true
                                            }
                                        }
                                    }
                                })

                                const analyticsKey = await enqueueMemberJoined(tx, member.id, userId as UserId, projectId as ProjectId, fetchedInvite.id, fetchedInvite.userId);
                                return { member, analyticsKey };
                            });
                            member = joined.member;
                            processAnalyticsIntentSoon(joined.analyticsKey);

                            if(PaymentResponse ==="OK" || PaymentResponse === "Awaiting") {
                                await updateTrial(userId)
                                assertHeld();
                                trialStatus = true;
                            }
                            
                            console.log("🚀 ~ file: invite.ts:191 ~ membersInvite ~ member:", member)
                            let createLogBody:CreateLogInput = {
                                log:`${member?.user.displayName} accepted an invitation for "${fetchedInvite.project.title}"`,
                                type:LogType.Invite,
                                status:Status.Normal,
                                LoggedById:userId
                              }
                              createLog(createLogBody)
                            
                        }

                    }
                    })
                }

                return({status:200, json:{member, trialStatus}})

            }
            
            return({status:101, json:[]})
        } catch (error) {
            console.log(error);
            return({status:500, json:{message:JSON.stringify(error)}})
        }

};

export default membersInvite;
