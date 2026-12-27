import type { AgentId, ProjectId, UserId } from '@/lib/ids';
import { taskTitleFromBrief } from '@/lib/ai/taskWriterDuplicateGuard';
import type { TaskWriterCustomFieldValue } from '@/lib/ai/taskWriterCustomFields';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';

const COMPOSE_TIMEOUT_MS = 45_000;
const FALLBACK_TITLE_MAX_LENGTH = 120;
const FALLBACK_REASON_MAX_LENGTH = 200;

type ComposeDraftModule = typeof import('@/app/api/ai/_lib/taskWriterDraft');
type ComposeDraft = Awaited<ReturnType<ComposeDraftModule['generateTaskWriterDraft']>>;

export type ComposeRequest = {
    projectId: ProjectId | number;
    aiMode: 'AiTaskWriter';
    PROMPT: string;
    taskTitle: string;
    taskDescription: string;
    customInstructions: string;
};

export type ComposeDraftRunner = (
    request: ComposeRequest,
    userId: UserId | number,
    agentId?: AgentId | string | null,
    abortSignal?: AbortSignal,
    teamScope?: AgentTokenTeamScope | null
) => Promise<ComposeDraft>;

export type ComposeCreateInput = {
    projectId: ProjectId | number;
    userId: UserId | number;
    agentId?: AgentId | string | null;
    teamScope?: AgentTokenTeamScope | null;
    title: string;
    titleWasExplicit: boolean;
    description: string;
    prompt?: string;
    customInstructions?: string;
    priorityWasExplicit: boolean;
    estimateWasExplicit: boolean;
    existingLabels: (string | number)[];
    generateDraft?: ComposeDraftRunner;
    timeoutMs?: number;
};

export type ComposeCreateResult = {
    composed: boolean;
    compose_fallback_reason?: string;
    title: string;
    description: string;
    priority?: number;
    estimate?: number;
    labelIds: (string | number)[];
    customFields?: TaskWriterCustomFieldValue[];
};

async function runWriter(
    input: ComposeCreateInput,
    request: ComposeRequest,
    abortSignal: AbortSignal
): Promise<ComposeDraft> {
    if (input.generateDraft) {
        return input.generateDraft(request, input.userId, input.agentId, abortSignal, input.teamScope);
    }
    const [{ generateTaskWriterDraft }, { taskWriterRequestSchema }] = await Promise.all([
        import('@/app/api/ai/_lib/taskWriterDraft'),
        import('@/app/api/ai/_lib/taskWriterRun')
    ]);
    return generateTaskWriterDraft(
        taskWriterRequestSchema.parse(request),
        input.userId,
        input.agentId,
        abortSignal,
        input.teamScope
    );
}

function briefOf(input: ComposeCreateInput) {
    const prompt = input.prompt?.trim();
    if (prompt) return prompt;
    return [input.title, input.description].filter(Boolean).join('\n\n');
}

function fallbackTitleOf(input: ComposeCreateInput) {
    const brief = briefOf(input);
    const derived = taskTitleFromBrief(brief);
    if (derived) return derived;
    const firstLine = brief
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
    return firstLine ? firstLine.slice(0, FALLBACK_TITLE_MAX_LENGTH).trim() : input.title;
}

function shortReason(value: unknown) {
    const message = typeof value === 'string' ? value : value instanceof Error ? value.message : '';
    return (message.trim() || 'Task Writer was unavailable').slice(0, FALLBACK_REASON_MAX_LENGTH);
}

type LabelSources = {
    existingLabels: (string | number)[];
    suggested?: string[];
    writerBrainLabelIds?: readonly string[];
};

function mergeLabels({ existingLabels, suggested, writerBrainLabelIds = [] }: LabelSources) {
    const explicitBrain = writerBrainLabelIds.some((id) => existingLabels.some((existing) => String(existing) === id));
    const kept = (suggested ?? []).filter((id) => !explicitBrain || !writerBrainLabelIds.includes(id));
    return [...new Set([...existingLabels, ...kept])];
}

export async function composeCreate(input: ComposeCreateInput): Promise<ComposeCreateResult> {
    const brief = briefOf(input).trim();
    const fallback: ComposeCreateResult = {
        composed: false,
        title: input.titleWasExplicit ? input.title : fallbackTitleOf(input),
        description: input.description,
        labelIds: mergeLabels({ existingLabels: input.existingLabels })
    };

    if (!brief) {
        return { ...fallback, compose_fallback_reason: 'Nothing to compose from' };
    }

    const timeoutMs = input.timeoutMs ?? COMPOSE_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`Task Writer timed out after ${timeoutMs}ms`));
        }, timeoutMs);
    });

    const writerPromise = runWriter(
        input,
        {
            projectId: input.projectId,
            aiMode: 'AiTaskWriter',
            PROMPT: brief,
            taskTitle: input.titleWasExplicit ? input.title : '',
            taskDescription: input.description,
            customInstructions: input.customInstructions ?? ''
        },
        controller.signal
    );

    try {
        const draft = await Promise.race([writerPromise, timedOut]);

        if (!draft.success) {
            return { ...fallback, compose_fallback_reason: shortReason(draft.error) };
        }

        const html = draft.html?.trim();
        if (!html) {
            return { ...fallback, compose_fallback_reason: 'Task Writer returned an empty draft' };
        }

        return {
            composed: true,
            title: draft.title?.trim() || fallback.title,
            description: html,
            ...(input.priorityWasExplicit || draft.priority === undefined ? {} : { priority: draft.priority }),
            ...(input.estimateWasExplicit || draft.estimate === undefined ? {} : { estimate: draft.estimate }),
            labelIds: mergeLabels({
                existingLabels: input.existingLabels,
                suggested: draft.labelIds,
                writerBrainLabelIds: draft.brainLabelIds
            }),
            ...(draft.customFields?.length ? { customFields: draft.customFields } : {})
        };
    } catch (error) {
        return { ...fallback, compose_fallback_reason: shortReason(error) };
    } finally {
        clearTimeout(timer);
        void writerPromise.catch((error: unknown) => {
            console.warn("[composeCreate] Task writer failed", error instanceof Error ? error.message : String(error));
        });
    }
}
