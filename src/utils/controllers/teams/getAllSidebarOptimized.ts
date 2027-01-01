import prisma from "@/lib/prisma";

const TRANSIENT_CONNECTION_CODES = new Set<unknown>(["P1001", "P1017", "P2024", "ECONNRESET", "ETIMEDOUT", "EPIPE"]);
const TRANSIENT_CONNECTION_MESSAGE = /connection terminated|timeout exceeded when trying to connect|server closed the connection unexpectedly|econnreset|etimedout|epipe/i;

const isTransientConnectionError = (error: unknown): boolean => {
    const seen = new Set<unknown>();
    let current = error;
    while (typeof current === "object" && current !== null && !seen.has(current)) {
        seen.add(current);
        if ("code" in current && TRANSIENT_CONNECTION_CODES.has(current.code)) return true;
        if (
            "meta" in current && typeof current.meta === "object" && current.meta !== null &&
            "code" in current.meta && TRANSIENT_CONNECTION_CODES.has(current.meta.code)
        ) return true;
        if ("message" in current && typeof current.message === "string" && TRANSIENT_CONNECTION_MESSAGE.test(current.message)) return true;
        current = "cause" in current ? current.cause : undefined;
    }
    return false;
};

const runWithConnectionRetry = async <T>(read: () => Promise<T>): Promise<T> => {
    try {
        return await read();
    } catch (error) {
        if (!isTransientConnectionError(error)) throw error;
        return read();
    }
};

const getAllTeamsSidebarOptimized = async (userId: number) => {
    try {
        if (!userId) {
            return {
                status: 304,
                json: []
            };
        }

        const teams = await runWithConnectionRetry(() => prisma.team.findMany({
            relationLoadStrategy: "join",
            where: {
                OR: [
                    {
                        googleAccount: { 
                            userId: userId 
                        }
                    },
                    {
                        projects: {
                            some: {
                                OR: [
                                    { ownerId: userId },
                                    { members: { some: { userId: userId, agentId: null } } }
                                ],
                                status: "Normal"
                            }
                        }
                    }
                ]
            },
            select: {
                id: true,
                title: true,
                googleAccountId: true,
                googleAccount: {
                    select: {
                        id: true,
                        userId: true
                    }
                },
                projects: {
                    where: {
                        OR: [
                            { ownerId: userId },
                            { members: { some: { userId: userId, agentId: null } } }
                        ],
                        status: "Normal"
                    },
                    select: {
                        id: true,
                        title: true,
                        name: true,
                        ownerId: true,
                        members: {
                            where: { agentId: null },
                            select: {
                                user: {
                                    select: {
                                        photoURL: true
                                    }
                                }
                            },
                            take: 8
                        },
                        _count: {
                            select: {
                                members: {
                                    where: { agentId: { not: null } }
                                }
                            }
                        },
                        owner: {
                            select: {
                                id: true,
                                displayName: true,
                                photoURL: true
                            }
                        },
                        team: {
                            select: {
                                id: true,
                                title: true
                            }
                        }
                    },
                    orderBy: {
                        id: 'asc'
                    },
                    take: 50
                },
                stripe_customer_id: true,
                activeSubscriptionPlanId:true,
                compedUntil: true,
                compedPlan: true,
                subscriptionPlan:{
                    select:{
                        id:true,
                        priceId:true
                    }
                }
            }
        }));

        const filteredTeams = teams.filter(team => team.projects.length > 0);

        return {
            status: 200,
            json: filteredTeams
        };

    } catch (error) {
        console.error("❌ getAllTeamsSidebarOptimized error:", error);
        return {
            status: isTransientConnectionError(error) ? 503 : 400,
            json: []
        };
    }
};

export default getAllTeamsSidebarOptimized;
