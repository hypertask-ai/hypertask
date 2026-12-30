import type { UserId, AgentId, TeamId, ProjectId, TaskId, SectionId } from '@/lib/ids'
import { forwardedRefusal, RefusalError, ServerError } from '@/lib/api/refusal'
import { waitUntil } from '@vercel/functions';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import prisma from '@/lib/prisma';
import { CREATION_AGENT_HEADER, CREATION_CHANNEL_HEADER, type CreationChannel } from '@/lib/telemetry/savedWork';
import type { Prisma, Project } from '@prisma/client';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { archivedBoardTicketRefusal } from '@/utils/controllers/projects/archivedBoardTickets';
import { taskDetailInclude } from './mappers';
import { unresolvedLabelMessage } from '@/lib/mcp/labelMessages';
import { sectionRefusal } from '@/lib/mcp/boards/sectionLookup';
import { PriorityConstants, EstimateConstants } from '@/lib/constants/constants';
import createLabelActivity from '@/utils/controllers/activities/createLabelActivity';
import {
    buildMcpImageUrls,
    persistUrlsForDescription,
} from '@/utils/controllers/urls/extractUrlsFromContent';
import { IUser } from '@/models/model';
import { signSession, SESSION_COOKIE } from '@/lib/auth/session';
import { slimUserForCookie } from '@/lib/auth/slimUserCookie';
import {
    persistAgentTaskUpdatedWebhook,
    publishAgentWebhookDeliveries,
} from '@/lib/agentWebhooks/outbox';
import type { AgentWebhookTaskLabel } from '@/lib/agentWebhooks/events';
import type { ActingAgent } from '@/lib/agents/activityAttribution';

const agentLabelRefs = (
    taskLabels: Array<{ label: { id: string; value: string | null } }>,
): AgentWebhookTaskLabel[] =>
  taskLabels.map(({ label }) => ({ id: label.id, value: label.value }));

export class TaskProjectScopeError extends RefusalError {
    readonly statusCode = 404;

    constructor(taskId: TaskId) {
        super({ status: 404, reason: 'not_found', message: `Task ${taskId} was not found in the requested project` });
        this.name = 'TaskProjectScopeError';
    }
}

async function emitAgentLabelChangeWebhook(
    tx: Prisma.TransactionClient,
    taskId: TaskId,
    userObj: { id: number; displayName?: string | null },
    before: Array<{ label: { id: string; value: string | null } }>,
    after: Array<{ label: { id: string; value: string | null } }>,
): Promise<string[]> {
    return persistAgentTaskUpdatedWebhook(tx, {
        taskId,
        actor: { userId: userObj.id as UserId, displayName: userObj.displayName },
        changes: {
            labels: {
                from: agentLabelRefs(before),
                to: agentLabelRefs(after),
            },
        },
    });
}

export async function validateProjectAccess(
    projectId: ProjectId,
    userId: UserId,
    agentId?: AgentId | null,
    teamScope?: AgentTokenTeamScope | null,
    options: { refuseArchivedBoard?: boolean } = {},
): Promise<{ project: any; error: null } | { project: null; error: { status: number; message: string } }> {
    const projectExists = await prisma.project.findFirst({
        where: { id: projectId, status: 'Normal' },
        select: { id: true }
    });

    if (!projectExists) {
        if (options.refuseArchivedBoard) {
            const archivedBoard = await prisma.project.findFirst({
                where: {
                    id: projectId,
                    status: 'Archive',
                    ...getProjectWhere(userId, agentId, teamScope),
                },
                select: { id: true, name: true, title: true, status: true }
            });
            const refusal = archivedBoard
                ? await archivedBoardTicketRefusal(archivedBoard, userId)
                : null;
            if (refusal) {
                return {
                    project: null,
                    error: { status: 400, message: refusal.message }
                };
            }
        }
        return {
            project: null,
            error: { status: 404, message: `Project with ID ${projectId} not found` }
        };
    }

    const project = await prisma.project.findFirst({
        where: {
            id: projectId,
            status: 'Normal',
            ...getProjectWhere(userId, agentId, teamScope),
        },
        select: {
            id: true,
            title: true,
            uniqueIdentifier: true,
            teamId: true
        }
    });

    if (!project) {
        return {
            project: null,
            error: { status: 403, message: 'User does not have permission to create tasks in this project' }
        };
    }

    recordAgentBoardScopeMiss(project.id);
    return { project, error: null };
}

export async function validateParentTask(
    projectId: ProjectId,
    parentTaskId?: number
): Promise<{ error: null } | { error: { status: number; message: string } }> {
    if (!parentTaskId) return { error: null };

    const parent = await prisma.task.findFirst({
        where: { id: parentTaskId, projectId, status: { not: 'Deleted' } },
        select: { id: true }
    });

    if (!parent) {
        return { error: { status: 404, message: `Parent task with ID ${parentTaskId} not found in this project` } };
    }

    return { error: null };
}

export async function getSectionForTask(
    projectId: ProjectId,
    sectionId?: SectionId,
    userId?: UserId
): Promise<{ section: any; error: null } | { section: null; error: { status: number; message: string } }> {
    let section;

    if (sectionId) {
        section = await prisma.section.findFirst({
            where: {
                id: sectionId,
                projectId,
                deleted: false
            }
        });

        if (!section) {
            const listColumns = userId !== undefined;
            return {
                section: null,
                error: { status: 404, message: await sectionRefusal(projectId, sectionId, listColumns) }
            };
        }
    } else {
        section = await prisma.section.findFirst({
            where: {
                projectId,
                visibility: true,
                deleted: false
            },
            orderBy: { ranking: 'asc' }
        });

        if (!section) {
            return {
                section: null,
                error: { status: 404, message: `No default section found in project ${projectId}` }
            };
        }
    }

    return { section, error: null };
}

export async function validateProjectMemberIds(
    projectId: Project['id'],
    userIds: number[]
): Promise<{ invalidIds: number[]; error: null } | { invalidIds: null; error: { status: number; message: string } }> {
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0) {
        return { invalidIds: [], error: null };
    }

    const project = await prisma.project.findFirst({
        relationLoadStrategy: 'join',
        where: { id: projectId, status: 'Normal' },
        select: {
            ownerId: true,
            members: {
                where: { agentId: null },
                select: { userId: true }
            }
        }
    });

    if (!project) {
        return {
            invalidIds: null,
            error: { status: 404, message: `Project with ID ${projectId} not found` }
        };
    }

    const allowedMemberIds = new Set([
        project.ownerId,
        ...project.members.map((member) => member.userId)
    ]);
    const invalidIds = uniqueUserIds.filter((userId) => !allowedMemberIds.has(userId));

    return { invalidIds, error: null };
}

export function matchLabelIds(
    projectLabels: { id: string; value: string | null }[],
    labels: (string | number)[]
): { ids: string[]; unresolved: string[] } {
    const byId = new Set(projectLabels.map(label => label.id));
    const byName = new Map(
        projectLabels
            .filter(label => label.value)
            .map(label => [label.value!.trim().toLowerCase(), label.id])
    );

    const ids: string[] = [];
    const unresolved: string[] = [];
    for (const entry of labels.map(label => String(label))) {
        const id = byId.has(entry)
            ? entry
            : byName.get(entry.trim().toLowerCase());
        if (id) {
            if (!ids.includes(id)) ids.push(id);
        } else {
            unresolved.push(entry);
        }
    }
    return { ids, unresolved };
}

export async function resolveLabelIds(
    projectId: ProjectId,
    labels: (string | number)[],
    preloadedProjectLabels?: Array<{ id: string; value: string | null }>,
): Promise<string[]> {
    if (labels.length === 0) return [];

    const projectLabels = preloadedProjectLabels ?? await prisma.label.findMany({
        where: { projectId },
        select: { id: true, value: true }
    });

    const { ids, unresolved } = matchLabelIds(projectLabels, labels);
    if (unresolved.length > 0) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: unresolvedLabelMessage(unresolved, projectLabels), forwarded: true });
    }

    return ids;
}

async function assertTaskBelongsToProject(
    tx: Prisma.TransactionClient,
    taskId: TaskId,
    projectId: ProjectId,
    userId: UserId,
    agentId?: AgentId | null,
    teamScope?: AgentTokenTeamScope | null,
): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ projectId: ProjectId }>>`
        SELECT "projectId"
        FROM "Task"
        WHERE "id" = ${taskId}
          AND "projectId" = ${projectId}
        FOR UPDATE
    `;
    if (rows.length === 0 || (teamScope != null && !await tx.task.findFirst({ where: { id: taskId, project: getProjectWhere(userId, agentId, teamScope) }, select: { id: true } }))) {
        throw new TaskProjectScopeError(taskId);
    }
}

export async function setTaskLabels(
    taskId: TaskId,
    projectId: ProjectId,
    labelIds: (string | number)[],
    userObj: { id: number; email: string; displayName?: string | null; photoURL?: string | null },
    fromAgent?: ActingAgent | null,
    teamScope?: AgentTokenTeamScope | null,
): Promise<void> {
    const resolvedIds = await resolveLabelIds(projectId, labelIds);
    const deliveryIds = await prisma.$transaction(async (tx) => {
        await assertTaskBelongsToProject(tx, taskId, projectId, userObj.id as UserId, fromAgent?.id as AgentId | undefined, teamScope);
        const existingTaskLabels = await tx.taskLabel.findMany({
            relationLoadStrategy: "join",
            where: { taskId },
            include: { label: true }
        });
        const resolvedIdSet = new Set(resolvedIds);
        const existingIdSet = new Set(existingTaskLabels.map(taskLabel => taskLabel.labelId));
        const removedTaskLabels = existingTaskLabels.filter(
            taskLabel => !resolvedIdSet.has(taskLabel.labelId)
        );
        const addedLabelIds = resolvedIds.filter(labelId => !existingIdSet.has(labelId));
        if (removedTaskLabels.length > 0) {
            await tx.taskLabel.deleteMany({
                where: {
                    taskId,
                    labelId: { in: removedTaskLabels.map(taskLabel => taskLabel.labelId) }
                }
            });

            for (const taskLabel of removedTaskLabels) {
                await createLabelActivity({
                    userObj,
                    toTaskLabel: taskLabel,
                    taskId,
                    status: 'Removed',
                    fromAgent,
                    transaction: tx,
                });
            }
        }

        for (const labelId of addedLabelIds) {
            const taskLabel = await tx.taskLabel.create({
                relationLoadStrategy: "join",
                data: { taskId, labelId },
                include: { label: true }
            });
            await createLabelActivity({
                userObj,
                toTaskLabel: taskLabel,
                taskId,
                status: 'Assigned',
                fromAgent,
                transaction: tx,
            });
        }

        if (removedTaskLabels.length === 0 && addedLabelIds.length === 0) return [];

        const finalTaskLabels = await tx.taskLabel.findMany({
            relationLoadStrategy: "join",
            where: { taskId },
            include: { label: true },
        });
        return emitAgentLabelChangeWebhook(
            tx,
            taskId as TaskId,
            userObj,
            existingTaskLabels,
            finalTaskLabels,
        );
    });
    try {
      await publishAgentWebhookDeliveries(deliveryIds);
    } catch (error) {
        console.warn('[task-labels] queue publish failed; outbox sweep will retry', error);
    }
}

export async function mutateTaskLabels(
    taskId: TaskId,
    projectId: ProjectId,
    changes: {
        add?: (string | number)[];
        remove?: (string | number)[];
        skipIfPresent?: (string | number)[];
        onlyIfUnedited?: boolean;
    },
    userObj: { id: number; email: string; displayName?: string | null; photoURL?: string | null },
    fromAgent?: ActingAgent | null,
    teamScope?: AgentTokenTeamScope | null,
): Promise<void> {
    const add = changes.add ?? [];
    const remove = changes.remove ?? [];
    const skipIfPresent = changes.skipIfPresent ?? [];
    const sharesProjectLabels = typeof prisma.label?.findMany === "function" &&
        [add, remove, skipIfPresent].filter((labels) => labels.length > 0).length >= 2;
    const projectLabels = sharesProjectLabels
        ? await prisma.label.findMany({ where: { projectId }, select: { id: true, value: true } })
        : undefined;
    const addIds = await resolveLabelIds(projectId, add, projectLabels);
    const removeIds = await resolveLabelIds(projectId, remove, projectLabels);
    const skipIfPresentIds = await resolveLabelIds(projectId, skipIfPresent, projectLabels);
    const deliveryIds = await prisma.$transaction(async (tx) => {
        await assertTaskBelongsToProject(tx, taskId, projectId, userObj.id as UserId, fromAgent?.id as AgentId | undefined, teamScope);
        const existing = await tx.taskLabel.findMany({
            relationLoadStrategy: "join",
            where: { taskId },
            include: { label: true },
        });
        if (changes.onlyIfUnedited && (existing.length > 0 || await tx.comment.findFirst({
            where: { taskId, activity: { path: ['type'], equals: 'TaskLabel' } },
            select: { id: true },
        }))) return [];
        const existingIds = new Set(existing.map(row => row.labelId));
        if (skipIfPresentIds.some(labelId => existingIds.has(labelId))) return [];
        let changed = false;

        for (const labelId of removeIds) {
            if (!existingIds.has(labelId)) continue;
            const taskLabel = existing.find(row => row.labelId === labelId);
            await tx.taskLabel.deleteMany({ where: { taskId, labelId } });
            changed = true;
            if (taskLabel) {
                await createLabelActivity({
                    userObj,
                    toTaskLabel: taskLabel,
                    taskId,
                    status: 'Removed',
                    fromAgent,
                    transaction: tx,
                });
            }
        }

        for (const labelId of addIds) {
            if (existingIds.has(labelId) || removeIds.includes(labelId)) continue;
            const taskLabel = await tx.taskLabel.create({
                relationLoadStrategy: "join",
                data: { taskId, labelId },
                include: { label: true }
            });
            changed = true;
            await createLabelActivity({
                userObj,
                toTaskLabel: taskLabel,
                taskId,
                status: 'Assigned',
                fromAgent,
                transaction: tx,
            });
        }

        if (!changed) return [];

        const finalTaskLabels = await tx.taskLabel.findMany({
            relationLoadStrategy: "join",
            where: { taskId },
            include: { label: true },
        });
        return emitAgentLabelChangeWebhook(
            tx,
            taskId as TaskId,
            userObj,
            existing,
            finalTaskLabels,
        );
    });
    try {
      await publishAgentWebhookDeliveries(deliveryIds);
    } catch (error) {
        console.warn('[task-labels] queue publish failed; outbox sweep will retry', error);
    }
}

export async function createTask(data: {
    projectId: ProjectId;
    title: string;
    description: string;
    sectionId: SectionId;
    sectionTitle: string;
    userId: UserId;
    priorityIndex: number;
    estimateIndex: number;
    dueDate?: Date;
    projectUniqueIdentifier: string | null;
    teamId: TeamId | null;
    images?: string[];
    labels?: (string | number)[];
    parentTaskId?: number;
    assigneeIds?: number[];
    agentId?: AgentId | null;
    teamScope?: AgentTokenTeamScope | null;
    agentTokenGeneration?: string | null;
    creationChannel: CreationChannel;
    analyticsAgentId?: string | null;
    initializeWriterDefaults?: boolean;
}) {
    const { projectId, title, description, sectionId, sectionTitle, userId, priorityIndex, estimateIndex, projectUniqueIdentifier, labels: labelIds, parentTaskId, agentId, assigneeIds, creationChannel, analyticsAgentId } = data;

    if (!projectUniqueIdentifier) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Project identifier is required', forwarded: true });
    }

    const [labelsResult, userResult, lastTaskResult] = await Promise.allSettled([
        labelIds && labelIds.length > 0
            ? prisma.label.findMany({ where: { id: { in: labelIds.map(id => String(id)) }, projectId }, select: { id: true } })
            : Promise.resolve([]),
        prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, displayName: true, photoURL: true } }),
        prisma.task.findFirst({ where: { sectionId, projectId, status: 'Normal' }, orderBy: { ranking: 'desc' }, select: { ranking: true } }),
    ]);

    if (labelsResult.status === 'rejected') throw labelsResult.reason;
    let tags: { id: string }[] = [];
    if (labelIds && labelIds.length > 0) {
        const validLabels: { id: string }[] = labelsResult.value;
        const validIds = new Set(validLabels.map(l => l.id));
        const invalidIds = labelIds.filter(id => !validIds.has(String(id)));
        if (invalidIds.length > 0) {
            throw new RefusalError({ status: 400, reason: 'invalid_field', message: `Label(s) not found in project: ${invalidIds.join(', ')}`, forwarded: true });
        }
        tags = validLabels.map(l => ({ id: l.id }));
    }

    if (userResult.status === 'rejected') throw userResult.reason;
    const user = userResult.value;
    if (!user) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'User not found', forwarded: true });
    }
    if (lastTaskResult.status === 'rejected') throw lastTaskResult.reason;
    const lastTask = lastTaskResult.value;

    const priority = priorityIndex > 0 
        ? PriorityConstants.find(p => p.priority_index === priorityIndex)
        : undefined;
    
    const estimate = estimateIndex > 0
        ? EstimateConstants.find(e => e.estimate_index === estimateIndex)
        : undefined;

    const generateRank = (await import('@/utils/generateRank')).default;
    const ranking = generateRank(lastTask?.ranking, undefined);

    const urlsToAdd = data.images && data.images.length > 0
        ? data.images.map((imageUrl: string) => {
            const urlPath = new URL(imageUrl).pathname;
            const extension = urlPath.split('.').pop()?.toLowerCase() || 'jpg';
            
            const mimeTypeMap: Record<string, string> = {
                'jpg': 'image/jpeg',
                'jpeg': 'image/jpeg',
                'png': 'image/png',
                'gif': 'image/gif',
                'webp': 'image/webp',
                'svg': 'image/svg+xml',
                'bmp': 'image/bmp'
            };
            
            const fileType = mimeTypeMap[extension] || 'image/jpeg';
            const fileName = `image-${Date.now()}.${extension}`;
            
            return {
                urlString: imageUrl,
                TaskId: 0,
                Attachment: true,
                attachmentType: fileType,
                title: fileName
            };
        })
        : undefined;

    const baseUrl = process.env.NEXT_PUBLIC_BASEURL 
        || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000');
    
    const apiUrl = `${baseUrl}/api/tasks/createGlobally`;
    
    const userCookie = JSON.stringify(slimUserForCookie({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        photoURL: user.photoURL ?? undefined
    }));
    const sessionToken = signSession({
        id: user.id,
        email: user.email,
        ...(agentId ? { agentId } : {}),
        teamScope: data.teamScope,
        agentTokenGeneration: data.agentTokenGeneration,
    });
    const authCookieHeader = `nookies_user=${encodeURIComponent(userCookie)}; ${SESSION_COOKIE}=${sessionToken}`;

    let assigneesMinimal: any[] | undefined = undefined
    if (assigneeIds && assigneeIds.length > 0) {
        const [memberCheckResult, assigneesResult] = await Promise.allSettled([
            validateProjectMemberIds(projectId, assigneeIds),
            prisma.user.findMany({
                where: { id: { in: assigneeIds } },
                select: { id: true, displayName: true, photoURL: true, email: true, uid: true },
            }),
        ]);
        if (memberCheckResult.status === 'rejected') throw memberCheckResult.reason;
        const memberCheck = memberCheckResult.value;
        if (memberCheck.error) {
            throw new RefusalError({ status: 400, reason: 'invalid_field', message: memberCheck.error.message, forwarded: true });
        }
        if (memberCheck.invalidIds.length > 0) {
            throw new RefusalError({ status: 400, reason: 'invalid_field', message: `User(s) ${memberCheck.invalidIds.join(', ')} are not members of this project and cannot be assigned.`, forwarded: true });
        }
        if (assigneesResult.status === 'rejected') throw assigneesResult.reason;
        assigneesMinimal = assigneesResult.value;
    }

    const response = await fetch(apiUrl, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'Content-Type': 'application/json',
            'Cookie': authCookieHeader,
            [CREATION_CHANNEL_HEADER]: creationChannel,
            ...(analyticsAgentId ? { [CREATION_AGENT_HEADER]: analyticsAgentId } : {}),
        },
        body: JSON.stringify({
            title,
            ...(data.initializeWriterDefaults ? { initializeWriterDefaults: true } : {}),
            userId,
            projectId,
            projectIdentifier: projectUniqueIdentifier,
            ranking,
            section_title: sectionTitle,
            sectionId,
            priority,
            estimate,
            description,
            dueDate: data.dueDate ?? undefined,
            tags,
            parentTask: undefined,
            relationsToAdd: undefined,
            urlsToAdd: urlsToAdd,
            assignees: assigneesMinimal,
            createTaskFromComment: undefined,
            parentTaskId: parentTaskId ?? undefined,
            agentId,
        })
    });

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({ message: 'Failed to create task' }));
        const message = errorData.message || errorData.error || `API call failed with status ${response.status}`;
        const error = forwardedRefusal(response.status, errorData.code ?? 'invalid_field', message) ?? new ServerError(message);
        Object.assign(
            error,
            errorData,
            { status: response.status, statusCode: response.status },
        );
        throw error;
    }

    const result = await response.json();
    
    if (result.error) {
        throw new ServerError(result.message || 'Failed to create task');
    }

    const taskWithDescription = await prisma.task.findUnique({
        relationLoadStrategy: "join",
        where: { id: result.newTask.id, ...(data.teamScope == null ? {} : { project: getProjectWhere(userId, agentId, data.teamScope) }) },
        include: taskDetailInclude(userId)
    });

    if (!taskWithDescription) {
        throw new ServerError('Task was created but could not be retrieved');
    }

    const imageUrls =
        data.images && data.images.length > 0
            ? buildMcpImageUrls(data.images, taskWithDescription.id)
            : [];

    await persistUrlsForDescription(
        description,
        taskWithDescription.id,
        imageUrls,
        { userId, agentId, teamScope: data.teamScope }
    );

    waitUntil((async () => {
        try {
            const { announceFeedbackTicket } = await import('@/lib/aiFeedback/slackLine');
            await announceFeedbackTicket({
                projectId,
                labelIds: labelIds?.map(String),
                uniqueIndex: taskWithDescription.uniqueIndex,
                title: taskWithDescription.title,
                userId,
            });
        } catch (error) {
            console.warn('[mcp-task-create] feedback Slack line failed', { taskId: taskWithDescription.id, error });
        }
    })());

    return taskWithDescription;
}
