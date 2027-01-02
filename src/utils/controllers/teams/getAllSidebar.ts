import prisma from "@/lib/prisma";

const getAllTeamsSidebar = async (userId: number) => {
    try {
        console.log("getAllTeamsSidebar called with userId:", userId);

        if (!userId) {
            console.log("No userId provided");
            return ({
                status: 304,
                json: []
            })
        }

        const owner = await prisma.googleAccount.findFirst({
            where: {
                userId: parseInt(userId.toString())
            },
            select: { id: true }
        })
        console.log("Owner found:", owner);

        if (!owner) {
            console.log("No owner found for userId:", userId);
            return ({
                status: 400,
                json: []
            })
        }

        const [owned_teams, member_projects] = await Promise.all([
            prisma.team.findMany({
                relationLoadStrategy: "join",
                where: {
                    googleAccount: { userId: parseInt(userId.toString()) },
                },
                include: {
                    projects: {
                        where: {
                            OR: [
                                {
                                    ownerId: parseInt(userId.toString())
                                },
                                {
                                    members: { some: { userId: userId, agentId: null } }
                                }
                            ],
                            status: "Normal",
                            googleAccount: { isNot: null },
                            teamId: { not: null },
                        },
                        include: {
                            members: { select: { user: { select: { photoURL: true } } } },
                            owner: true,
                            team: true,
                        },
                        orderBy: {
                            id: 'asc'
                        }
                    },
                    googleAccount: true
                }
            }),
            prisma.member.findMany({
                select: { projectId: true },
                where: {
                    userId: parseInt(userId.toString()),
                    agentId: null,
                }
            })
        ]);
        console.log("Owned teams:", owned_teams);
        console.log("Member projects:", member_projects);

        const memberProjectIds = member_projects.map((item) => item.projectId);
        console.log("Member project IDs:", memberProjectIds);

        const participating_teams = memberProjectIds.length === 0 ? [] : await prisma.team.findMany({
            relationLoadStrategy: "join",
            where: {
                NOT: {
                    googleAccountId: owner.id
                },
                projects: {
                    some: {
                        AND: [
                            {
                                id: {
                                    in: memberProjectIds,
                                }
                            },
                            {
                                status: "Normal"
                            }
                        ]
                    }
                }
            },
            include: {
                projects: {
                    where: {
                        OR: [
                            {
                                members: { some: { userId: userId, agentId: null } }
                            },
                            {
                                ownerId: parseInt(userId.toString())
                            }
                        ],
                        status: "Normal",
                    },
                    include: {
                        members: { select: { user: { select: { photoURL: true } } } },
                        owner: true,
                        team: true,
                    },
                    orderBy: {
                        id: 'asc'
                    }
                },
                googleAccount: true
            }
        })
        console.log("Participating teams:", participating_teams);

        const json = [...owned_teams, ...participating_teams];
        const filteredJson = json.filter(team => team.projects.length > 0);
        console.log("Filtered teams (with projects):", filteredJson);

        return ({
            status: 200,
            json: filteredJson
        })
    } catch (error) {
        console.log("Error in getAllTeamsSidebar:", error);
        return ({
            status: 400,
            json: []
        })
    }
};

export default getAllTeamsSidebar;