import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { inlineAgentImagesForUser } from "@/lib/media/inlineAgentImages.server";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport';
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, readMcpRouteJsonBody as readJsonBody } from '@/lib/mcp/routeWrapper'

import { getMcpSessionAgentSummary } from '@/lib/mcp/agents';
import { getMcpOperationContext } from '@/lib/mcp/operationContext';
import { NextRequest, NextResponse } from 'next/server';
import { validateCreateTaskBody } from '@/lib/mcp/tasks/validators';
import { validateProjectAccess, getSectionForTask, createTask, validateParentTask, validateProjectMemberIds, matchLabelIds } from '@/lib/mcp/tasks/services';
import { composeCreate } from '@/lib/mcp/tasks/composeCreate';
import { mapTaskToDetail } from '@/lib/mcp/tasks/mappers';
import type { CreateTaskBody } from '@/lib/mcp/tasks/types';
import type { CreatedTaskResponse } from '@/lib/mcp/registry/tasks-create';
import { generateCorrelationId } from '@/lib/mcp-server/utils/correlation';
import { sanitizeRichHtml } from '@/utils/helperFunctions/sanitizeRichHtml';
import { IdempotencyAccessError, IdempotencyInProgressError, normalizeIdempotencyKey, withIdempotency } from '@/lib/mcp/idempotency/idempotencyStore';
import { buildFieldError } from '@/lib/mcp/fieldError';
import { requireRole } from '@/lib/mcp/agents/scopes';
import { isAgentOnBoard } from '@/utils/controllers/agents/boardMembers';
import prisma from '@/lib/prisma';

export type CreateTaskResponse = CreatedTaskResponse;

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
    const correlationId = request.headers.get('X-Correlation-ID');

    try {
        const rateLimited = await checkMcpRateLimit(request);
        if (rateLimited) return rateLimited;
        const ctx = await validateMcpAuth(request);
        if (!ctx) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'Authentication error',
                    message: 'Invalid or expired JWT token',
                    ...(correlationId && { correlationId })
                },
                { status: 401 }
            );
        }
        if (ctx.agentId) {
            const scopeError = await requireRole(ctx, 'write');
            if (scopeError) return scopeError;
        }
        const user = ctx.user;
        const parsedBody = await readJsonBody<CreateTaskBody>(request);
        if (!parsedBody.ok) return parsedBody.response;
        const body = parsedBody.body;
        if (body.dry_run !== undefined && typeof body.dry_run !== 'boolean') {
            return NextResponse.json(
                {
                    ...buildFieldError('invalid_field', 'dry_run', 'Validation error'),
                    message: 'dry_run must be a boolean',
                    details: { field: 'dry_run', code: 'invalid_type' },
                    ...(correlationId && { correlationId })
                },
                { status: 400 }
            );
        }
        const dryRun = body.dry_run ?? false;
        const { dry_run: _dryRun, ...idempotencyBody } = body;

        let clientIdempotencyKey: string | null;
        try {
            clientIdempotencyKey = normalizeIdempotencyKey(
                request.headers.get('Idempotency-Key')
            );
        } catch (error) {
            return NextResponse.json(
                {
                    ...buildFieldError('invalid_field', 'Idempotency-Key', 'Validation error'),
                    message: error instanceof Error ? error.message : 'Invalid Idempotency-Key header',
                    details: { field: 'Idempotency-Key', code: 'invalid_length' },
                    ...(dryRun && { valid: false }),
                    ...(correlationId && { correlationId })
                },
                { status: 400 }
            );
        }

        const validation = validateCreateTaskBody(body, correlationId, dryRun);

        if (!validation.valid) {
            return validation.response;
        }

        if (typeof body.description === 'string' && body.description.trim().length === 0 && !validation.data.compose) {
            return NextResponse.json(
                {
                    ...buildFieldError('invalid_field', 'description', 'Description cannot be empty'),
                    ...(dryRun && { valid: false }),
                    ...(correlationId && { correlationId })
                },
                { status: 400 }
            );
        }

        const { project_id, title, description, section_id, priority, estimate, due_date, images, labels, parent_task_id, assignee_ids } = validation.data;

        const projectCheck = await validateProjectAccess(project_id, user.id, ctx.agentId, ctx.teamScope, { refuseArchivedBoard: true });
        if (projectCheck.error) {
            const status = projectCheck.error.status;
            return NextResponse.json(
                {
                    ...buildFieldError(
                        status === 404 ? 'not_found' : status === 400 ? 'invalid_field' : 'forbidden',
                        'project_id',
                        status === 404 ? 'Not found' : status === 400 ? projectCheck.error.message : 'Permission error',
                    ),
                    message: projectCheck.error.message,
                    ...(dryRun && { valid: false }),
                    ...(correlationId && { correlationId })
                },
                { status: projectCheck.error.status }
            );
        }

        if (ctx.agentId && !(await isAgentOnBoard(project_id, ctx.agentId))) {
            return NextResponse.json(
                {
                    ...buildFieldError('forbidden', 'project_id', 'Permission error'),
                    message: `This agent is not a member of this board. Request access with the hypertask_request_board_access tool (project_id ${project_id}); your owner approves it in Inbox → Decisions.`,
                    ...(dryRun && { valid: false }),
                    ...(correlationId && { correlationId })
                },
                { status: 403 }
            );
        }

        const sectionCheck = await getSectionForTask(project_id, section_id, user.id);
        if (sectionCheck.error) {
            return NextResponse.json(
                {
                    ...buildFieldError('not_found', 'section_id', 'Not found'),
                    message: sectionCheck.error.message,
                    ...(dryRun && { valid: false }),
                    ...(correlationId && { correlationId })
                },
                { status: sectionCheck.error.status }
            );
        }

        let labelIds = labels;
        if (labels && labels.length > 0) {
            const projectLabels = await prisma.label.findMany({
                where: { projectId: project_id },
                select: { id: true, value: true }
            });
            const match = matchLabelIds(projectLabels, labels);
            const missing = match.unresolved;
            labelIds = match.ids;
            if (missing.length > 0) {
                return NextResponse.json(
                    {
                        ...buildFieldError('not_found', 'labels', 'Not found'),
                        message: `Label(s) not found on board ${project_id}: ${missing.join(', ')}. Available labels: ${projectLabels.map(label => label.value).filter(Boolean).join(', ') || 'none'}.`,
                        ...(dryRun && { valid: false }),
                        ...(correlationId && { correlationId })
                    },
                    { status: 404 }
                );
            }
        }

        const parentCheck = await validateParentTask(project_id, parent_task_id);
        if (parentCheck.error) {
            return NextResponse.json(
                {
                    ...buildFieldError('not_found', 'parent_task_id', 'Not found'),
                    message: parentCheck.error.message,
                    ...(dryRun && { valid: false }),
                    ...(correlationId && { correlationId })
                },
                { status: parentCheck.error.status }
            );
        }

        if (assignee_ids && assignee_ids.length > 0) {
            const memberCheck = await validateProjectMemberIds(project_id, assignee_ids);
            if (memberCheck.error) {
                return NextResponse.json(
                    {
                        ...buildFieldError(
                            memberCheck.error.status === 404 ? 'not_found' : 'invalid_field',
                            'assignee',
                            memberCheck.error.status === 404 ? 'Not found' : 'Validation error'
                        ),
                        message: memberCheck.error.message,
                        ...(dryRun && { valid: false }),
                        ...(correlationId && { correlationId })
                    },
                    { status: memberCheck.error.status }
                );
            }

            if (memberCheck.invalidIds.length > 0) {
                return NextResponse.json(
                    {
                        ...buildFieldError('invalid_field', 'assignee', 'Validation error'),
                        message: `User(s) ${memberCheck.invalidIds.join(', ')} are not members of this project and cannot be assigned.`,
                        details: { field: 'assignee_ids', code: 'not_project_member', invalidIds: memberCheck.invalidIds },
                        ...(dryRun && { valid: false }),
                        ...(correlationId && { correlationId })
                    },
                    { status: 400 }
                );
            }
        }

        if (dryRun) {            const sanitizedDescription = await inlineAgentImagesForUser(sanitizeRichHtml(description || ''), user.id, { inlineImages: validation.data.inline_images, attachments: images?.map((url) => ({ url })) });
            return NextResponse.json(
                {
                    success: true,
                    dry_run: true,
                    valid: true,
                    would: {
                        project_id,
                        title,
                        description: sanitizedDescription,
                        section_id: sectionCheck.section.id,
                        priority: priority ?? 0,
                        estimate: estimate ?? 0,
                        due_date,
                        images: images || [],
                        labels: labels || [],
                        parent_task_id,
                        assignee_ids: assignee_ids || []
                    }
                },
                { status: 200 }
            );
        }

        const response = await withIdempotency(
            'create_task',
            user.id,
            clientIdempotencyKey,
            idempotencyBody,
            async (): Promise<CreateTaskResponse> => {
                let createdTitle = title;
                let createdDescription = description;
                let createdPriority = priority;
                let createdEstimate = estimate;
                let createdLabelIds = labelIds;
                let composition: Awaited<ReturnType<typeof composeCreate>> | null = null;

                if (validation.data.compose) {
                    composition = await composeCreate({
                        projectId: project_id,
                        userId: user.id,
                        agentId: ctx.agentId,
                        teamScope: ctx.teamScope,
                        title,
                        titleWasExplicit: typeof body.title === 'string' && body.title.trim().length > 0,
                        description: description ?? '',
                        prompt: validation.data.prompt,
                        customInstructions: validation.data.custom_instructions,
                        priorityWasExplicit: body.priority !== undefined,
                        estimateWasExplicit: body.estimate !== undefined,
                        existingLabels: labelIds ?? []
                    });
                    createdTitle = composition.title;
                    createdDescription = composition.description;
                    createdPriority = composition.priority ?? priority;
                    createdEstimate = composition.estimate ?? estimate;
                    createdLabelIds = composition.labelIds;
                }

                const task = await createTask({
                    projectId: project_id,
                    title: createdTitle,
                    description: await inlineAgentImagesForUser(sanitizeRichHtml(createdDescription || ''), user.id, { inlineImages: validation.data.inline_images, attachments: images?.map((url) => ({ url })) }),
                    sectionId: sectionCheck.section.id,
                    sectionTitle: sectionCheck.section.section_title,
                    userId: user.id,
                    priorityIndex: createdPriority ?? 0,
                    estimateIndex: createdEstimate ?? 0,
                    dueDate: due_date ? new Date(due_date) : undefined,
                    projectUniqueIdentifier: projectCheck.project.uniqueIdentifier,
                    teamId: projectCheck.project.teamId,
                    images: images || [],
                    labels: createdLabelIds || [],
                    parentTaskId: parent_task_id || undefined,
                    assigneeIds: assignee_ids && assignee_ids.length > 0 ? assignee_ids : undefined,
                    agentId: ctx.agentId || undefined, teamScope: ctx.teamScope, agentTokenGeneration: ctx.agentTokenGeneration,
                    creationChannel: getMcpOperationContext(request) ? 'mcp' : 'api',
                });

                if (composition?.customFields?.length) {
                    try {
                        const { saveWriterCustomFieldValues } = await import('@/utils/controllers/customFields');
                        await saveWriterCustomFieldValues(task.id, composition.customFields);
                    } catch (error) {
                        console.warn('[mcp/create_task] custom field save failed', { taskId: task.id, error });
                    }
                }

                const sessionAgent = await getMcpSessionAgentSummary(ctx.agentId, user.id);

                return {
                    success: true,
                    task: mapTaskToDetail(task, user.id),
                    message: 'Task created successfully',
                    ...(sessionAgent ? { agent: sessionAgent } : {}),
                    ...(composition ? {
                        composed: composition.composed,
                        ...(composition.composed ? {} : { compose_fallback_reason: composition.compose_fallback_reason })
                    } : {})
                };
            },
            ctx.teamScope != null ? ctx.agentId : undefined,
            ctx.teamScope
        );

        return NextResponse.json(response, { status: 200 });
    } catch (error) {
        if (isPlanLimitReachedError(error)) {
            const refusal = planLimitResponse(error);
            return NextResponse.json(refusal.body, { status: refusal.status });
        }
        if (error instanceof IdempotencyAccessError) return NextResponse.json({ error: error.message }, { status: 404 })
        if (error instanceof IdempotencyInProgressError) {
            return NextResponse.json(
                { success: false, error: error.message, ...(correlationId && { correlationId }) },
                { status: 409 }
            );
        }

        const refusal = refusalOf(error);
        if (refusal) return refusalResponse(refusal);
        reportMcpOperationCrash(request, error);
        const failureId = correlationId ?? generateCorrelationId();
        console.error('[mcp/create_task] failed', { correlationId: failureId, errorName: error instanceof Error ? error.name : typeof error });
        return NextResponse.json(
            {
                success: false,
                error: 'Internal server error',
                message: 'An unexpected error occurred while creating the task',
                correlationId: failureId
            },
            { status: 500 }
        );
    }

  })(request)
}
