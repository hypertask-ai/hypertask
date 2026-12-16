

import { ITeam } from "@/models/model";

import prisma from "@/lib/prisma";
import { VISIBLE_ROW_STATUS } from "@/lib/db/softDeleteReads";


const getAllTeams = async (userId:number) => {
        try {
            if (!userId) {
                
                return ({
                    status:304,
                    json:[]
                })
            }
            const parsedUserId = parseInt(userId.toString())
            const [owner, member_project] = await Promise.all([
                prisma.googleAccount.findFirst({
                    where: { userId: parsedUserId },
                    select: { id: true },
                }),
                prisma.member.findMany({
                    select: { projectId: true },
                    where: { userId: parsedUserId, agentId: null },
                }),
            ])
            if (!owner) {
                return ({
                    status:400,
                    json:[]
                })
            }

            const projectIds = member_project.map((item) => item.projectId)

            const [owned_teams, participating_teams] = await Promise.all([
            prisma.team.findMany({
                relationLoadStrategy: "join",
                where:{
                    googleAccountId:owner.id
                },
                include:{
                    projects:{
                        where: {status: VISIBLE_ROW_STATUS},
                        include: {
                            tasks: {
                                include: {
                                    assignees: {
                                        include: {
                                            user: true
                                        }
                                    },
                                    comments: {select: {id: true}},
        
                                },
                                where: {status: 'Normal'},
                                
                            },
                            members: {include: {user: true}},
                            owner:true,
                            section:{
                                where:{
                                    deleted:false,
                                    visibility:true
                                },
                                orderBy:{
                                    ranking:"asc"
                                }
                            },
                            team:true
        
                        },
                        orderBy: {
                            id: 'asc'
                        }
                    }
                }
            }),
            projectIds.length
                ? prisma.team.findMany({
                relationLoadStrategy: "join",
                where:{
                    projects:{
                        some:{

                            id:{
                                in:projectIds,
                            }
                        }
                    }
                },
                include:{
                    projects:{
                        where:{
                            status: VISIBLE_ROW_STATUS,
                            id:{
                                in:projectIds
                            }
                        },
                        include: {
                            tasks: {
                                include: {
                                    assignees: {
                                        include: {
                                            user: true
                                        }
                                    },
                                    comments: {select: {id: true}},
        
                                },
                                where: {status: 'Normal'},
                                
                            },
                            members: {include: {user: true}},
                            owner:true,
                            section:{
                                where:{
                                    deleted:false,
                                    visibility:true
                                },
                                orderBy:{
                                    ranking:"asc"
                                }
                            },
                            team:true
        
                        },
                        orderBy: {
                            id: 'asc'
                        }
                    }
                }
            })
                : Promise.resolve([]),
            ])
                    
            return ({
                status:200,
                json:[...owned_teams, ...participating_teams]
            })
        } catch (error) {
            console.log(error);
            return ({
                status:400,
                json:[]
            })
        }

};

export default getAllTeams;