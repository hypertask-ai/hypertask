import type { UserId, AgentId, ProjectId } from '@/lib/ids';
import { RefusalError } from '@/lib/api/refusalError';
import type { ForwardedRefusalStatus } from '@/lib/api/refusal';
import { savedViewBoardAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import prisma from '@/lib/prisma';
import { ValidationError } from '@/lib/mcp-server/utils/errors';
import { getUniqueSlug, getViewUrl } from '@/utils/controllers/projects/views/viewsHelperAPIfunctions';
import { matchLabelIds, validateProjectAccess, validateProjectMemberIds } from '@/lib/mcp/tasks/services';
import { unresolvedLabelMessage } from '@/lib/mcp/labelMessages';
import { broadcastBoardChange } from '@/lib/realtime/server';
import { sanitizeBoardFilters } from '@/utils/helperFunctions/Views/BoardFilterSanitizer';
import { EmptySections, Prisma, SortingMode, SortingOrder, SubtaskSetting, ViewVisibility } from '@prisma/client';
import { DEFAULT_SUBTASK_SETTING, type TBoardSortingLevel } from '@/models/Views/model';
import { sanitizeSortingStack } from '@/utils/helperFunctions/Views/ViewsHelperFunctions';
import {
    acquireBoardFilterWriteLock,
    assertViewIsNotManagedSmartSplit,
    validateBoardFilterLabelReferences,
} from '@/utils/controllers/projects/views/boardFilterWriteLock';
import { allBoardColumns, canonicalBoardColumns, normalizeNativeBoardFilters } from './nativeBoardSettings';

export type LabelMatchMode = 'ALL' | 'ANY' | 'HIDE';

export type CreateViewFilters = {
    label_names?: string[];
    assignee_ids?: Array<number | string>;
    match?: 'ALL' | 'ANY';
    label_match?: LabelMatchMode;
};

export type CreateViewInput = {
    agentId?: AgentId | null;
    teamScope?: AgentTokenTeamScope | null;
    projectId: ProjectId;
    userId: UserId;
    title: string;
    visibility?: ViewVisibility;
    filters?: CreateViewFilters;
    board_filters?: unknown;
    visible_section_ids?: number[];
    sorting_mode?: SortingMode;
    sorting_order?: SortingOrder;
    sorting_stack?: TBoardSortingLevel[];
    subtask_setting?: SubtaskSetting;
    board_empty_sections?: EmptySections;
    setAsDefault?: boolean;
};

function assertEmptySections(value: unknown): asserts value is EmptySections | undefined {
    if (value !== undefined && value !== EmptySections.Show && value !== EmptySections.Hidden) {
        throw new RefusalError({ status: 400, reason: 'invalid_value', message: 'board_empty_sections must be Show or Hidden', forwarded: true });
    }
}

type BoardFilterEntry = { type: string; searchPayload: unknown[]; match?: LabelMatchMode };

function withLabelMatch(
    entry: BoardFilterEntry | undefined,
    explicit: LabelMatchMode | undefined,
    previous?: unknown,
): BoardFilterEntry | undefined {
    if (!entry) return entry;
    const match = explicit ?? (previous === 'ALL' || previous === 'HIDE' ? previous : undefined);
    if (match === 'ALL' || match === 'HIDE') return { ...entry, match };
    return { type: entry.type, searchPayload: entry.searchPayload };
}

async function buildLabelsFilterEntry(
    projectId: ProjectId,
    labelNames?: string[],
    userId?: UserId,
    labelMatch?: LabelMatchMode,
): Promise<BoardFilterEntry | undefined> {
    if (!labelNames?.length) return undefined;

    const projectLabels = await prisma.label.findMany({
        where: { projectId },
        select: { id: true, value: true },
    });
    const { ids, unresolved } = matchLabelIds(projectLabels, labelNames);
    if (unresolved.length) {
        if (userId !== undefined) {
            throw new ValidationError(unresolvedLabelMessage(unresolved, projectLabels));
        }
        throw new ValidationError(
            `Label(s) not found in project: ${unresolved.join(', ')}`
        );
    }
    return withLabelMatch({
        type: 'Labels',
        searchPayload: ids.map((id) => ({ id })),
    }, labelMatch);
}

async function buildAssigneesFilterEntry(
    projectId: ProjectId,
    assigneeIds?: Array<number | string>
): Promise<BoardFilterEntry | undefined> {
    if (!assigneeIds?.length) return undefined;

    const uniqueAssigneeIds = [...new Set(assigneeIds)];
    const userIds = uniqueAssigneeIds.filter(
        (assigneeId): assigneeId is number => typeof assigneeId === 'number'
    );
    const agentIds = uniqueAssigneeIds.filter(
        (assigneeId): assigneeId is string => typeof assigneeId === 'string'
    );

    const agentLookup = Promise.allSettled([
        agentIds.length
            ? prisma.agent.findMany({
                where: {
                    id: { in: agentIds },
                    revokedAt: null,
                    members: { some: { projectId } },
                },
                select: { id: true, displayName: true },
            })
            : Promise.resolve([]),
    ]);
    const { invalidIds, error } = await validateProjectMemberIds(projectId, userIds);
    if (error) throw new RefusalError({ status: error.status as ForwardedRefusalStatus, reason: error.status === 403 ? 'forbidden' : 'not_found', message: error.message, forwarded: true });
    if (invalidIds.length) {
        throw new RefusalError({ status: 400, reason: 'invalid_value', message: `assignee ${invalidIds[0]} is neither a project member nor an agent on this board`, forwarded: true });
    }

    const members = userIds.length
        ? await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, uid: true, displayName: true, photoURL: true },
        })
        : [];
    const [agentResult] = await agentLookup;
    if (agentResult.status === 'rejected') throw agentResult.reason;
    const agents = agentResult.value;
    const membersById = new Map(members.map((member) => [member.id, member]));
    const missingUserId = userIds.find((userId) => !membersById.has(userId));
    if (missingUserId !== undefined) {
        throw new RefusalError({ status: 400, reason: 'invalid_value', message: `assignee ${missingUserId} is neither a project member nor an agent on this board`, forwarded: true });
    }
    const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
    const missingAgentId = agentIds.find((agentId) => !agentsById.has(agentId));
    if (missingAgentId !== undefined) {
        throw new RefusalError({ status: 400, reason: 'invalid_value', message: `assignee ${missingAgentId} is neither a project member nor an agent on this board`, forwarded: true });
    }

    return {
        type: 'Assignees',
        searchPayload: uniqueAssigneeIds.map((assigneeId) =>
            typeof assigneeId === 'number'
                ? membersById.get(assigneeId)!
                : agentsById.get(assigneeId)!
        ),
    };
}

async function buildValidatedNativeBoardFilters(projectId: ProjectId, value: unknown) {
    const normalized = normalizeNativeBoardFilters(value);
    const entries = normalized.addedFilters as Array<{
        type: string;
        match?: 'ALL' | 'ANY';
        searchPayload: Array<{ id?: number | string }>;
    }>;
    const assignees = entries.find((entry) => entry.type === 'Assignees');
    if (!assignees) return normalized;

    const canonical = await buildAssigneesFilterEntry(
        projectId,
        assignees.searchPayload.map((item) => item.id!).filter((id) => id !== undefined)
    );
    return {
        ...normalized,
        addedFilters: canonical
            ? entries.map((entry) =>
                  entry.type === 'Assignees'
                      ? { ...canonical, ...(assignees.match ? { match: assignees.match } : {}) }
                      : entry
              )
            : entries.filter((entry) => entry.type !== 'Assignees'),
    };
}

function boardFilterEntries(value: unknown): Array<{ type?: unknown; match?: unknown }> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const added = (value as { addedFilters?: unknown }).addedFilters;
    if (!Array.isArray(added)) return [];
    return added.filter(
        (entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    ) as Array<{ type?: unknown; match?: unknown }>;
}

async function applyLegacyFiltersToBoardFilters(
    projectId: ProjectId,
    baseBoardFilters: unknown,
    filters: CreateViewFilters,
    userId: UserId | undefined,
) {
    const base = baseBoardFilters && typeof baseBoardFilters === 'object' && !Array.isArray(baseBoardFilters)
        ? baseBoardFilters as { matchFilters?: unknown }
        : {};
    const baseAddedFilters = boardFilterEntries(baseBoardFilters);
    const storedEntry = (type: string) =>
        baseAddedFilters.find((entry) => entry.type === type) as BoardFilterEntry | undefined;
    const otherEntries = baseAddedFilters.filter(
        (entry) => entry.type !== 'Labels' && entry.type !== 'Assignees'
    );

    const keepMatch = (entry: BoardFilterEntry | undefined, type: 'Labels' | 'Assignees') => {
        if (!entry) return entry;
        const previous = storedEntry(type)?.match;
        return previous === 'ALL' || previous === 'ANY' ? { ...entry, match: previous } : entry;
    };

    const assigneesLookup = Promise.allSettled([
        buildAssigneesFilterEntry(projectId, filters.assignee_ids),
    ]);
    const labelsEntry = filters.label_names === undefined
        ? withLabelMatch(storedEntry('Labels'), filters.label_match, storedEntry('Labels')?.match)
        : withLabelMatch(
              await buildLabelsFilterEntry(projectId, filters.label_names, userId),
              filters.label_match,
              storedEntry('Labels')?.match,
          );
    const [assigneesResult] = await assigneesLookup;
    if (assigneesResult.status === 'rejected') throw assigneesResult.reason;
    const assigneesEntry = filters.assignee_ids === undefined
        ? storedEntry('Assignees')
        : keepMatch(assigneesResult.value, 'Assignees');
    const existingMatchFilters =
        base.matchFilters === 'ALL' || base.matchFilters === 'ANY' ? base.matchFilters : undefined;

    return sanitizeBoardFilters({
        matchFilters: filters.match ?? existingMatchFilters ?? 'ANY',
        addedFilters: [...otherEntries, labelsEntry, assigneesEntry].filter(
            (entry) => entry !== undefined
        ),
    });
}

async function buildBoardFilters(projectId: ProjectId, filters?: CreateViewFilters, userId?: UserId) {
    const addedFilters: BoardFilterEntry[] = [];

    const [labelsEntry, assigneesEntry] = await Promise.all([
        buildLabelsFilterEntry(
            projectId,
            filters?.label_names,
            userId,
            filters?.label_match,
        ),
        buildAssigneesFilterEntry(projectId, filters?.assignee_ids),
    ]);
    if (labelsEntry) addedFilters.push(labelsEntry);
    if (assigneesEntry) addedFilters.push(assigneesEntry);

    return {
        matchFilters: filters?.match ?? 'ANY',
        addedFilters,
    };
}

export async function createView(input: CreateViewInput) {
    const { projectId, userId, title } = input;
    if (input.teamScope != null) {
        const access = await validateProjectAccess(projectId, userId, input.agentId, input.teamScope);
        if (access.error) throw new RefusalError({ status: access.error.status as ForwardedRefusalStatus, reason: access.error.status === 403 ? 'forbidden' : 'not_found', message: access.error.message, forwarded: true });
    }
    assertEmptySections(input.board_empty_sections);

    const [existingResult, boardFiltersResult, boardColumnsResult] = await Promise.allSettled([
        prisma.view.findFirst({
            where: { title, project_view: { projectId } },
            select: { id: true },
        }),
        input.board_filters === undefined
            ? buildBoardFilters(projectId, input.filters, userId).then(sanitizeBoardFilters)
            : buildValidatedNativeBoardFilters(projectId, input.board_filters),
        input.visible_section_ids === undefined
            ? allBoardColumns(projectId)
            : canonicalBoardColumns(projectId, input.visible_section_ids),
    ]);
    if (existingResult.status === 'rejected') throw existingResult.reason;
    if (existingResult.value) {
        throw new ValidationError(`A view titled "${title}" already exists on this board`);
    }
    if (boardFiltersResult.status === 'rejected') throw boardFiltersResult.reason;
    if (boardColumnsResult.status === 'rejected') throw boardColumnsResult.reason;
    const board_filters = boardFiltersResult.value;
    const boardColumns = boardColumnsResult.value;
    const sortingMode = input.sorting_mode ?? 'Manual';
    const sortingStack = sanitizeSortingStack(input.sorting_stack, sortingMode);

    const { view, slug } = await prisma.$transaction(async (tx) => {
        if (input.teamScope != null) {
            await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
            if (!await tx.project.findFirst({ where: { id: projectId, ...savedViewBoardAccessWhere(userId, input.agentId, input.teamScope) }, select: { id: true } })) throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Project not found or access denied', forwarded: true });
        }
        const project_view = await tx.project_View.upsert({
            create: { projectId },
            update: {},
            where: { projectId },
        });
        await acquireBoardFilterWriteLock(tx, projectId);
        await validateBoardFilterLabelReferences(tx, projectId, board_filters);
        const viewWrite = (async () => tx.view.create({
            data: {
                title,
                project_view_id: project_view.id,
                userId,
                visibility: input.visibility ?? 'Public',
                board_sorting_mode: sortingMode,
                board_sorting_order: input.sorting_order ?? 'Descending',
                board_sorting_stack: sortingStack as unknown as Prisma.InputJsonValue,
                board_subtask_setting: input.subtask_setting ?? DEFAULT_SUBTASK_SETTING,
                board_empty_sections: input.board_empty_sections ?? EmptySections.Show,
                board_filters: board_filters as unknown as Prisma.InputJsonValue,
                board_columns_view: boardColumns as unknown as Prisma.InputJsonValue | undefined,
                lastUsedAt: new Date(),
            },
        }))();
        const slugLookup = (async () => getUniqueSlug(project_view.id, title))();
        const [viewResult, slugResult] = await Promise.allSettled([viewWrite, slugLookup]);
        if (viewResult.status === 'rejected') throw viewResult.reason;
        if (slugResult.status === 'rejected') throw slugResult.reason;
        const view = viewResult.value;
        const slug = slugResult.value;
        await Promise.all([
            slug ? tx.view.update({ where: { id: view.id }, data: { slug } }) : undefined,
            input.setAsDefault
                ? tx.project_View.update({ where: { projectId }, data: { default_view_id: view.id } })
                : undefined,
        ]);
        return { view, slug };
    });

    broadcastBoardChange(projectId, { originUserId: userId });

    return {
        id: view.id,
        title: view.title,
        slug,
        url: slug ? getViewUrl(projectId, slug) : null,
        visibility: view.visibility,
        projectId,
        filters: board_filters,
        sorting_mode: view.board_sorting_mode,
        sorting_order: view.board_sorting_order,
        sorting_stack: view.board_sorting_stack,
        board_columns_view: boardColumns,
        board_subtask_setting: view.board_subtask_setting,
        board_empty_sections: view.board_empty_sections,
        isDefault: Boolean(input.setAsDefault),
    };
}

export type UpdateViewInput = {
    viewId: string;
    userId: UserId;
    agentId?: AgentId | null;
    teamScope?: AgentTokenTeamScope | null;
    title?: string;
    visibility?: ViewVisibility;
    filters?: CreateViewFilters;
    board_filters?: unknown;
    visible_section_ids?: number[];
    sorting_mode?: SortingMode;
    sorting_order?: SortingOrder;
    sorting_stack?: TBoardSortingLevel[];
    subtask_setting?: SubtaskSetting;
    board_empty_sections?: EmptySections;
    setAsDefault?: boolean;
};

export async function updateView(input: UpdateViewInput) {
    const { viewId, userId, agentId } = input;
    assertEmptySections(input.board_empty_sections);

    const view = await prisma.view.findUnique({
        relationLoadStrategy: 'join',
        where: { id: viewId },
        select: {
            id: true,
            title: true,
            userId: true,
            visibility: true,
            board_filters: true,
            board_sorting_mode: true,
            project_view: {
                select: { id: true, projectId: true, default_view_id: true },
            },
        },
    });
    if (!view) throw new RefusalError({ status: 400, reason: 'not_found', message: 'View does not exist', forwarded: true });

    const projectId = view.project_view.projectId as ProjectId;
    const access = await validateProjectAccess(projectId, userId, agentId, input.teamScope);
    if (access.error) throw new RefusalError({ status: access.error.status as ForwardedRefusalStatus, reason: access.error.status === 403 ? 'forbidden' : 'not_found', message: access.error.message, forwarded: true });

    if (view.visibility === 'Private' && view.userId !== userId) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: "Cannot edit another user's private view", forwarded: true });
    }
    if (input.visibility !== undefined && view.userId !== userId) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: "Only the view's owner can change its visibility", forwarded: true });
    }

    const data: Prisma.ViewUpdateInput = {};

    const renamedTitle = input.title !== view.title ? input.title : undefined;
    const [boardFiltersResult, boardColumnsResult, clashResult, slugResult] = await Promise.allSettled([
        (async () => {
            const baseBoardFilters = input.board_filters === undefined
                ? view.board_filters
                : await buildValidatedNativeBoardFilters(projectId, input.board_filters);
            return input.filters === undefined
                ? baseBoardFilters
                : applyLegacyFiltersToBoardFilters(projectId, baseBoardFilters, input.filters, userId);
        })(),
        (async () => input.visible_section_ids === undefined
            ? undefined
            : canonicalBoardColumns(projectId, input.visible_section_ids))(),
        (async () => renamedTitle === undefined
            ? null
            : prisma.view.findFirst({
                where: {
                    title: renamedTitle,
                    project_view: { projectId },
                    id: { not: viewId },
                },
                select: { id: true },
            }))(),
        (async () => renamedTitle === undefined
            ? null
            : getUniqueSlug(view.project_view.id, renamedTitle))(),
    ]);

    if (input.board_filters !== undefined) {
        if (boardFiltersResult.status === 'rejected') throw boardFiltersResult.reason;
        data.board_filters = boardFiltersResult.value as Prisma.InputJsonValue;
    }
    if (boardColumnsResult.status === 'rejected') throw boardColumnsResult.reason;
    if (boardColumnsResult.value !== undefined) {
        data.board_columns_view = boardColumnsResult.value as unknown as Prisma.InputJsonValue;
    }

    if (renamedTitle !== undefined) {
        if (clashResult.status === 'rejected') throw clashResult.reason;
        if (clashResult.value) {
            throw new RefusalError({ status: 400, reason: 'invalid_value', message: `A view titled "${renamedTitle}" already exists on this board`, forwarded: true });
        }
        data.title = renamedTitle;
        if (slugResult.status === 'rejected') throw slugResult.reason;
        if (slugResult.value) data.slug = slugResult.value;
    }

    if (input.visibility !== undefined) data.visibility = input.visibility;
    if (input.sorting_mode !== undefined) data.board_sorting_mode = input.sorting_mode;
    if (input.sorting_order !== undefined) data.board_sorting_order = input.sorting_order;
    if (input.subtask_setting !== undefined) data.board_subtask_setting = input.subtask_setting;
    if (input.board_empty_sections !== undefined) data.board_empty_sections = input.board_empty_sections;
    if (input.sorting_stack !== undefined) {
        data.board_sorting_stack = sanitizeSortingStack(
            input.sorting_stack,
            input.sorting_mode ?? view.board_sorting_mode
        ) as unknown as Prisma.InputJsonValue;
    }
    if (input.filters !== undefined && input.board_filters === undefined) {
        if (boardFiltersResult.status === 'rejected') throw boardFiltersResult.reason;
        data.board_filters = boardFiltersResult.value as Prisma.InputJsonValue;
    }

    const updateArgs = {
        where: { id: viewId },
        data,
        select: {
            id: true,
            title: true,
            slug: true,
            visibility: true,
            board_filters: true,
            board_sorting_mode: true,
            board_sorting_order: true,
            board_sorting_stack: true,
            board_columns_view: true,
            board_subtask_setting: true,
            board_empty_sections: true,
        },
    } satisfies Prisma.ViewUpdateArgs;
    const updated = await prisma.$transaction(async (tx) => {
        if (input.teamScope != null) {
            await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
            if (!await tx.project.findFirst({ where: { id: projectId, ...savedViewBoardAccessWhere(userId, input.agentId, input.teamScope) }, select: { id: true } })) throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Project not found or access denied', forwarded: true });
        }
        await acquireBoardFilterWriteLock(tx, projectId);
        const [smartSplitResult, labelRefResult] = await Promise.allSettled([
            (async () => assertViewIsNotManagedSmartSplit(tx, projectId, viewId))(),
            (async () => data.board_filters !== undefined
                ? validateBoardFilterLabelReferences(tx, projectId, data.board_filters)
                : null)(),
        ]);
        if (smartSplitResult.status === 'rejected') throw smartSplitResult.reason;
        if (labelRefResult.status === 'rejected') throw labelRefResult.reason;
        const [result] = await Promise.all([
            tx.view.update(updateArgs),
            input.setAsDefault
                ? tx.project_View.update({ where: { projectId }, data: { default_view_id: viewId } })
                : undefined,
        ]);
        return result;
    });

    broadcastBoardChange(projectId, { originUserId: userId });

    return {
        id: updated.id,
        title: updated.title,
        slug: updated.slug,
        url: updated.slug ? getViewUrl(projectId, updated.slug) : null,
        visibility: updated.visibility,
        projectId,
        filters: sanitizeBoardFilters(updated.board_filters),
        sorting_mode: updated.board_sorting_mode,
        sorting_order: updated.board_sorting_order,
        sorting_stack: updated.board_sorting_stack,
        board_columns_view: updated.board_columns_view,
        board_subtask_setting: updated.board_subtask_setting,
        board_empty_sections: updated.board_empty_sections,
        isDefault: input.setAsDefault
            ? true
            : view.project_view.default_view_id === viewId,
    };
}

export async function applyView(input: { viewId: string; userId: UserId; agentId?: AgentId | null; teamScope?: AgentTokenTeamScope | null }) {
    const { viewId, userId, agentId } = input;

    const view = await prisma.view.findUnique({
        relationLoadStrategy: 'join',
        where: { id: viewId },
        select: {
            id: true,
            title: true,
            userId: true,
            visibility: true,
            project_view: {
                select: { id: true, projectId: true, default_view_id: true },
            },
        },
    });
    if (!view) throw new RefusalError({ status: 400, reason: 'not_found', message: 'View does not exist', forwarded: true });

    const projectId = view.project_view.projectId as ProjectId;
    const access = await validateProjectAccess(projectId, userId, agentId, input.teamScope);
    if (access.error) throw new RefusalError({ status: access.error.status as ForwardedRefusalStatus, reason: access.error.status === 403 ? 'forbidden' : 'not_found', message: access.error.message, forwarded: true });

    if (view.visibility === 'Private' && view.userId !== userId) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: "Cannot switch to another user's private view", forwarded: true });
    }

    const isDefault = view.project_view.default_view_id === viewId;
    const appliedViewId = isDefault ? null : viewId;

    const apply = async (db: Prisma.TransactionClient) => {
        if (input.teamScope != null) {
            await db.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
            if (!await db.project.findFirst({ where: { id: projectId, ...savedViewBoardAccessWhere(userId, agentId, input.teamScope) }, select: { id: true } })) throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Project not found or access denied', forwarded: true });
        }
        const now = new Date();
        const userProjectViewWrite = (async () => db.user_Project_View.upsert({
            create: {
                userId,
                project_view_id: view.project_view.id,
                appliedViewId,
            },
            update: { appliedViewId },
            where: {
                user_project: { userId, project_view_id: view.project_view.id },
            },
        }))();
        const viewUpdate = (async () => db.view.update({ where: { id: viewId }, data: { lastUsedAt: now } }))();
        const viewLastUsedWrite = (async () => db.view_Last_Used.upsert({
            create: { userId, viewId, lastUsedAt: now },
            update: { lastUsedAt: now },
            where: { user_view_last_used: { userId, viewId } },
        }))();
        const [userProjectViewResult, viewUpdateResult, viewLastUsedResult] = await Promise.allSettled([
            userProjectViewWrite,
            viewUpdate,
            viewLastUsedWrite,
        ]);
        if (userProjectViewResult.status === 'rejected') throw userProjectViewResult.reason;
        if (viewUpdateResult.status === 'rejected') throw viewUpdateResult.reason;
        if (viewLastUsedResult.status === 'rejected') throw viewLastUsedResult.reason;
        const userProjectView = userProjectViewResult.value;

        if (userProjectView.unsavedViewId && userProjectView.unsavedViewId !== viewId) {
            await db.view
                .delete({ where: { id: userProjectView.unsavedViewId, ...(input.teamScope != null ? { project_view: { projectId, project: savedViewBoardAccessWhere(userId, agentId, input.teamScope) } } : {}) } })
                .catch((error: unknown) => {
                    console.warn("[views] unsaved view cleanup failed", error);
                    return undefined;
                });
        }
    };
    if (input.teamScope != null) await prisma.$transaction(apply);
    else await apply(prisma);

    broadcastBoardChange(projectId, { originUserId: userId });

    return {
        applied_view_id: appliedViewId,
        is_default: isDefault,
        view: { id: view.id, title: view.title, projectId },
    };
}

export async function deleteView(viewId: string, userId: UserId, agentId?: AgentId | null, teamScope?: AgentTokenTeamScope | null) {
    const view = await prisma.view.findUnique({
        relationLoadStrategy: 'join',
        where: { id: viewId },
        select: {
            id: true,
            title: true,
            userId: true,
            visibility: true,
            project_view: { select: { projectId: true, default_view_id: true } },
        },
    });
    if (!view) throw new RefusalError({ status: 400, reason: 'not_found', message: 'View does not exist', forwarded: true });

    const access = await validateProjectAccess(view.project_view.projectId as ProjectId, userId, agentId, teamScope);
    if (access.error) throw new RefusalError({ status: access.error.status as ForwardedRefusalStatus, reason: access.error.status === 403 ? 'forbidden' : 'not_found', message: access.error.message, forwarded: true });

    if (view.visibility === 'Private' && view.userId !== userId) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: "Cannot delete another user's private view", forwarded: true });
    }
    if (view.project_view.default_view_id === view.id) {
        throw new RefusalError({ status: 400, reason: 'invalid_field', message: "This is the board's default view. Make another view the default before deleting it.", forwarded: true });
    }

    await prisma.$transaction(async (tx) => {
        if (teamScope != null) {
            await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${view.project_view.projectId} FOR UPDATE`;
            if (!await tx.project.findFirst({ where: { id: view.project_view.projectId, ...savedViewBoardAccessWhere(userId, agentId, teamScope) }, select: { id: true } })) throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Project not found or access denied', forwarded: true });
        }
        await acquireBoardFilterWriteLock(tx, view.project_view.projectId);
        await assertViewIsNotManagedSmartSplit(
            tx,
            view.project_view.projectId,
            view.id
        );

        await tx.user_Project_View.updateMany({
            where: { appliedViewId: view.id },
            data: { appliedViewId: null },
        });
        await tx.user_Project_View.updateMany({
            where: { unsavedViewId: view.id },
            data: { unsavedViewId: null },
        });
        await tx.view_Last_Used.deleteMany({ where: { viewId: view.id } });
        const deleted = await tx.view.deleteMany({
            where: {
                id: view.id,
                project_view: { default_view_id: { not: view.id } },
            },
        });
        if (deleted.count === 0) {
            throw new RefusalError({ status: 400, reason: 'invalid_field', message: "This is the board's default view. Make another view the default before deleting it.", forwarded: true });
        }
    });

    broadcastBoardChange(view.project_view.projectId as ProjectId, { originUserId: userId });

    return { id: view.id, title: view.title, projectId: view.project_view.projectId };
}
