import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next"
import type { Prisma, PrismaClient } from "@prisma/client"
import upsertTaskDescription from "../description/common-description-create";
import prisma from "@/lib/prisma";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";
import { waitUntil } from "@vercel/functions";
import { scheduleClassifyNewTaskAiLabels } from "@/lib/ai/labelClassifier";
import type { AgentId, ProjectId, SectionId, TaskId, UserId } from "@/lib/ids";
import { getNextUniqueTaskIndex } from "./getNextUniqueTaskIndex";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { ArchivedBoardTicketError, assertBoardTakesNewTickets } from "@/utils/controllers/projects/archivedBoardTickets";
import { autoAssignForSection } from "@/utils/controllers/assignees/autoAssignForSection";
import { createTaskWithBoardWebhookOutbox, WebhookTaskSnapshot } from "@/lib/mcp/webhooks/taskEvents";
import { publishBoardWebhookDeliveries } from "@/lib/mcp/webhooks/outbox";
import {
  emitAgentTaskCreatedWebhook,
  markAgentTaskCreatedReady,
  persistAgentTaskCreatedPending,
} from "@/lib/agentWebhooks/outbox";

const TASK_UNIQUE_INDEX_ADVISORY_LOCK_CLASS = 9428471;

type TaskDb = Pick<PrismaClient, "task" | "taskNumberAlias" | "project">

export function buildWebhookTaskSnapshot(
  row: {
    id: number;
    ticketNumber: string | null;
    projectId: number;
    title: string;
    status: WebhookTaskSnapshot["status"];
    dueDate: Date | null;
    startDate: Date | null;
    sectionId: number | null;
    priority: { id: string; priority_index: number; Priority_Value: string } | null;
  },
  sectionTitle: string,
): WebhookTaskSnapshot {
  return {
    id: row.id,
    ticketNumber: row.ticketNumber,
    projectId: row.projectId as ProjectId,
    title: row.title,
    status: row.status,
    dueDate: row.dueDate,
    startDate: row.startDate ?? null,
    sectionId: row.sectionId as SectionId | null,
    section: sectionTitle,
    priority: row.priority,
  };
}
interface IProps {
    title: string;
    description: string;
    section: string; 
    userId: number; 
    ranking: string; 
    projectId: number; 
    sectionId: number; 
    index?:number
    currentUser: { id: number };
    agentId?: string | null;
    teamScope?: AgentTokenTeamScope | null;
  }
export const getUniqueTaskCount = async (
    projectId: number,
    db: TaskDb = prisma
): Promise<number> => {
    return (await getNextUniqueTaskIndex(projectId, db)) - 1;
};

const recordTeamTaskCreated = async (teamId: string | null | undefined): Promise<void> => {
    if (!teamId) return;
    const increment = { total_tasks: { increment: 1 } };
    const updated = await prisma.team_Activity.updateMany({ where: { teamId }, data: increment });
    if (updated.count > 0) return;
    await prisma.team_Activity
        .create({ data: { teamId, total_tasks: 1 } })
        .catch(() => prisma.team_Activity.updateMany({ where: { teamId }, data: increment }));
};

const create = async ({title, description, section, userId, ranking, projectId,sectionId,index,currentUser,agentId,teamScope}:IProps) => {
        try {
            const allowedProject = await prisma.project.findFirst({
                where: {
                    id: projectId,
                    ...taskWriteAccessWhere(currentUser.id, agentId, teamScope),
                },
                select: { id: true, name: true, title: true, status: true },
            })
            if (!allowedProject)
            return ({
                status:404,
                json:{ message: "Project not found or access denied" }
            })

            await assertBoardTakesNewTickets(allowedProject, currentUser.id);

            recordAgentBoardScopeMiss(allowedProject.id, "write");
            const [sectionExists, existingTask] = await Promise.all([
                prisma.section.findFirst({
                    where:{
                        id:sectionId
                    },
                    select: { id: true, section_title: true }
                }),
                index == 0
                    ? prisma.task.findFirst({
                        where: {
                            sectionId: sectionId,
                            status: "Normal",
                        },
                        select: { id: true },
                    })
                    : Promise.resolve(null),
            ])
            console.log("🚀 ~ create ~ sectionExists:", sectionExists)

            if (!sectionExists) 
            return ({
                status:400,
                json:{ message: "Section Doesn't Exist" }
            })


            
            const currentDate = new Date();

            let task;
            let boardWebhookDeliveryIds: string[] = [];
            const body = {title,
                description,
                section,
                userId,
                ranking,
                projectId,
                sectionId,
                updatedAt: currentDate,}
            await logPersonal(userId, "create task", { projectId, sectionId, outcome: "started" })
            const taskCreatedActor = {
                userId: currentUser.id,
                agentId: agentId ?? null,
            } as { userId: UserId; agentId: AgentId | null }
            const lockAndAllocateTicket = async (tx: Prisma.TransactionClient) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_UNIQUE_INDEX_ADVISORY_LOCK_CLASS}::int, ${projectId}::int)`;
                const [projectResult, indexResult] = await Promise.allSettled([
                    (async () => await tx.project.findUnique({ where: { id: projectId }, select: { uniqueIdentifier: true, firstTaskPointerTaskId: true } }))(),
                    (async () => {
                        const nextUniqueIndex = await getNextUniqueTaskIndex(projectId, tx);
                        return nextUniqueIndex;
                    })(),
                ]);
                if (projectResult.status === "rejected") throw projectResult.reason;
                if (indexResult.status === "rejected") throw indexResult.reason;
                return { getProject: projectResult.value, nextUniqueIndex: indexResult.value };
            }
            if (index == 0 && existingTask != null){

                const created = await createTaskWithBoardWebhookOutbox(prisma, taskCreatedActor, async (tx) => {
                  const { getProject, nextUniqueIndex } = await lockAndAllocateTicket(tx);
                  const row = await tx.task.create({
                    data: {
                        ...body,
                        uniqueIndex: nextUniqueIndex,
                        ticketNumber:getProject?.uniqueIdentifier+"-"+nextUniqueIndex.toString(),
                        priority:{
                            create:{
                                priority_index:1,
                                sectionId:sectionId,
                                Priority_Value:"Urgent",
                                projectId:projectId,
                                addedByUserId:userId
                            }
                        }
                    },
                    include:{
                        priority:true,
                        project:{select:{teamId:true}},
                        taskLabels:{include:{label:true}}
                    },
                    relationLoadStrategy: "join",
                  })
                  await persistAgentTaskCreatedPending(tx, row.id as TaskId)
                  return { taskId: row.id as TaskId, firstTaskPointerTaskId: getProject?.firstTaskPointerTaskId ?? null, result: row, webhookTask: buildWebhookTaskSnapshot(row, sectionExists.section_title) }
                }, "web", null, projectId)
                task = created.result as typeof created.result & { id: TaskId }
                boardWebhookDeliveryIds = created.boardWebhookDeliveryIds
            }
            else{
                const created = await createTaskWithBoardWebhookOutbox(prisma, taskCreatedActor, async (tx) => {
                  const { getProject, nextUniqueIndex } = await lockAndAllocateTicket(tx);
                  const row = await tx.task.create({
                    data: {
                        ...body,
                        uniqueIndex: nextUniqueIndex,
                        ticketNumber:getProject?.uniqueIdentifier+"-"+nextUniqueIndex.toString(),
                    },
                    include:{
                        priority:true,
                        project:{select:{teamId:true}},
                        taskLabels:{include:{label:true}}
                    },
                    relationLoadStrategy: "join",
                  })
                  await persistAgentTaskCreatedPending(tx, row.id as TaskId)
                  return { taskId: row.id as TaskId, firstTaskPointerTaskId: getProject?.firstTaskPointerTaskId ?? null, result: row, webhookTask: buildWebhookTaskSnapshot(row, sectionExists.section_title) }
                }, "web", null, projectId)
                task = created.result as typeof created.result & { id: TaskId }
                boardWebhookDeliveryIds = created.boardWebhookDeliveryIds
            }
            const [autoAssigned] = await Promise.all([
                upsertTaskDescription({
                    content: "",
                    taskId: task.id,
                    creatorId: userId,
                    actingUserId: currentUser.id,
                }).then(() => autoAssignForSection({
                    taskId: task.id,
                    projectId,
                    sectionId,
                    currentUserId: currentUser.id,
                    agentAssignerId: agentId,
                })),
                recordTeamTaskCreated(task.project.teamId),
                logPersonal(userId, "create task", { projectId, sectionId, taskId: task.id, outcome: "created" }, body),
                publishBoardWebhookDeliveries(boardWebhookDeliveryIds),
                prisma.drafts.create({data:{taskId:task.id,userId:userId, type:"Description", projectId:projectId, saved:false, content:"" }}),
                prisma.drafts.create({data:{taskId:task.id,userId:userId, type:"Comment", projectId:projectId, saved:false }})
            ])
            waitUntil((async () => {
                const { upsertTaskToTurbopuffer } = await import("@/utils/controllers/turbopuffer/turbopufferHelper");
                await upsertTaskToTurbopuffer(task.id);
            })().catch((error) => console.error("[task-create] search indexing failed", { taskId: task.id, error })));
            scheduleClassifyNewTaskAiLabels(task.id as TaskId, projectId as ProjectId)

            if (autoAssigned === "pending") {
                console.warn("[task-create] auto-assignment did not complete; retrying the pending task.created handoff", {
                    taskId: task.id,
                });
                try {
                    const { recoverPendingAgentTaskCreatedWebhook } = await import(
                        "@/lib/agentWebhooks/taskCreatedRecovery"
                    );
                    const recoveryResult = await recoverPendingAgentTaskCreatedWebhook(task.id, {
                        userId: currentUser.id as UserId,
                        agentId: agentId as AgentId | null | undefined ?? null,
                    });
                    if (recoveryResult === "recovered") {
                    } else if (recoveryResult === "pending") {
                        console.warn("[task-create] task.created handoff remains pending for the recovery sweep", {
                            taskId: task.id,
                        });
                    }
                } catch (error) {
                    console.error("[task-create] pending task.created recovery failed", {
                        taskId: task.id,
                        error,
                    });
                    const { ensurePendingAgentTaskCreatedWebhook } = await import(
                        "@/lib/agentWebhooks/outbox"
                    );
                    await ensurePendingAgentTaskCreatedWebhook(task.id).catch(
                        (fallbackError) => {
                            console.error("[task-create] could not requeue pending task.created handoff", {
                                taskId: task.id,
                                error: fallbackError,
                            });
                        },
                    );
                }
            } else {
                try {
                    await markAgentTaskCreatedReady(task.id);
                    await emitAgentTaskCreatedWebhook({
                        taskId: task.id,
                        actor: {
                            userId: currentUser.id as UserId,
                            agentId: agentId as AgentId | null | undefined ?? null,
                        },
                    });
                } catch (error) {
                    console.error("[task-create] agent task.created webhook failed", {
                        taskId: task.id,
                        error,
                    });
                    const { ensurePendingAgentTaskCreatedWebhook } = await import(
                        "@/lib/agentWebhooks/outbox"
                    );
                    await ensurePendingAgentTaskCreatedWebhook(task.id).catch(
                        (fallbackError) => {
                            console.error("[task-create] could not requeue failed task.created handoff", {
                                taskId: task.id,
                                error: fallbackError,
                            });
                        },
                    );
                }
            }

            return ({
                status:200,
                json:task
            })
        } catch (error) {
            if (error instanceof ArchivedBoardTicketError) return { status: 400, json: { message: error.message } };
            if (isPlanLimitReachedError(error)) {
                const refusal = planLimitResponse(error)
                return { status: refusal.status, json: refusal.body }
            }
            console.log(error)
            return ({
                status:500,
                json:{message:"Something Went Wrong!"}
            })
        }

}

export default create;
