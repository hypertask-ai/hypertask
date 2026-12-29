import type { UserId } from "@/lib/ids";
import { sanitizeProjectBoardFilters } from "@/utils/helperFunctions/Views/BoardFilterSanitizer";
import { boardDefaultShowsSubtasks } from "@/lib/savedViews/boardDefaultSubtasks";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { liveTaskWhere } from "@/lib/db/liveTaskWhere";
import prisma from "@/lib/prisma";
import { getProjectViewInclude } from "./getAll";

const getFirst = async (userId:number, { withTasks = false }: { withTasks?: boolean } = {}) => {
        try {
            if (!userId) {
                return({
                    status:400,
                    json:{ message: "User id is required" }
                })
            }
            const user = await prisma.user.findUnique({
                where: {
                    id: userId
                },
                select: { id: true }
            })
            if (!user) {
                return({
                    status:400,
                    json:{ message: "User not found" }
                })
            }
            const projectInclude = {
                ...(withTasks ? { tasks: { where: liveTaskWhere() } } : {}),
                section: true,
                ai_custom_instructions: true,
                project_view: getProjectViewInclude({ currentUserId: userId }),
            };

            const showsSubtasksPromise = boardDefaultShowsSubtasks(userId as UserId);
            void showsSubtasksPromise.catch((error) => {
                console.warn("[getFirst] Subtask visibility read failed:", error instanceof Error ? error.message : String(error));
            });
            const accessWhere = getProjectWhere(userId);
            let project = await prisma.project.findFirst({
                where: {
                    ...accessWhere,
                    status: "Normal",
                    googleAccount: { isNot: null },
                    teamId: { not: null },
                },
                include: projectInclude,
                relationLoadStrategy: "join",
            });

            if (!project) {
                project = await prisma.project.findFirst({
                    where: {
                        ...accessWhere,
                        status: "Normal",
                    },
                    include: projectInclude,
                    relationLoadStrategy: "join",
                    orderBy: { id: "desc" },
                });
            }

            if (!project) return { status: 200, json: null };
            const showsSubtasks = await showsSubtasksPromise;
            return({
                status:200,
                json:sanitizeProjectBoardFilters(project, userId, false, showsSubtasks)
            })
        } catch (error) {
            console.log(error);
            return({
                status:400,
                json:{ message: JSON.stringify(error) }
            })
        }
    
};

export default getFirst;