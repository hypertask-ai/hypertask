import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { taskWriterDateContext, taskWriterDueDateInstructions } from "@/lib/ai/taskWriterDueDate";
import type { TaskWriterCustomFieldDefinition } from "@/lib/ai/taskWriterCustomFields";
import { taskWriteAccessWhere , projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { isEmptyComposeTarget } from "@/lib/ai/composeTaskTarget";

import { z } from "zod";

import {
  createDocumentAttachmentSummary,
  createTaskAuthoringStyle,
  createTaskWriterPromptParts,
  createTaskWriterUserContent,
  extractImgSrcs,
  retrieveTaskWriterContext,
  selectTaskWriterModel,
} from "@/app/api/ai/_lib/editorAi";
import {
  loadCurrentTaskContext,
  resolveAiUsageTaskId,
} from "@/app/api/ai/_lib/currentTaskContext";
import {
  createTaskWriterSystemPromptTemplate,
  formatTaskWriterRetrievedContext,
  TASK_WRITER_RESEARCH_REQUEST_RULE,
  TASK_WRITER_TICKET_TYPE_RULE,
  TASK_WRITER_TICKET_TYPE_MARKER,
} from "@/app/api/ai/_lib/taskWriterPrompt";
import {
  buildTaskWriterRetrievalQuery,
  formatBoardVocabulary,
  formatRelatedTicketCandidates,
  formatStyleExamples,
  TASK_WRITER_RELATED_CANDIDATE_LIMIT,
  TASK_WRITER_STYLE_EXAMPLE_LIMIT,
  taskWriterCandidateUrl,
} from "@/app/api/ai/_lib/taskWriterBoardResearch";
import { resolveSkills } from "@/app/api/ai/_lib/skills";
import { getProjectTeamProviderContext } from "@/app/api/ai/_lib/providerGate";
import { isAiFeatureEnabled } from "@/lib/systemModelLadder";
import type { JevDuplicateDraft } from "@/lib/ai/jevDuplicateCheck";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { doneColumnTitles, type DoneColumnInput } from "@/lib/doneColumns";
import prisma from "@/lib/prisma";
import { BOARD_TEMPLATE_LIMIT } from "@/app/api/ai/_lib/boardTemplateContext";
import { authorizeIndexedRows } from "@/lib/rag/authorizeIndexedRows";
import { searchTasks } from "@/utils/controllers/turbopuffer/turbopufferHelper";
import { cachedInstructionsForUser } from "@/app/api/ai/_lib/promptCache";
import type { UserId, AgentId, TeamId, ProjectId, TaskId } from "@/lib/ids";

const byokProviderFlagSchema = z
  .object({
    provider: z.string().optional().nullable(),
    enabled: z.boolean().optional().nullable(),
    ciphertext: z.string().optional().nullable(),
  })
  .passthrough();

const taskWriterFileSchema = z
  .object({
    fileName: z.string().optional().nullable(),
    url: z.string().optional().nullable(),
    base64: z.string().optional().nullable(),
    data: z.string().optional().nullable(),
    mimeType: z.string().optional().nullable(),
    type: z.string().optional().nullable(),
  })
  .passthrough();

export const taskWriterRequestSchema = z.object({
  projectId: z.coerce.number().int(),
  teamId: z.unknown().optional(),
  PROMPT: z.string().optional().default(""),
  customInstructions: z.string().optional().default(""),
  sourceSelected: z.string().optional(),
  modelSelected: z.string().nullable().optional(),
  modelOptionId: z.string().nullable().optional(),
  timeZone: z.string().max(64).optional(),
  aiMode: z.string().optional().default("AiTaskWriter"),
  images64: z.array(taskWriterFileSchema).optional().default([]),
  pdfs64: z.array(taskWriterFileSchema).optional().default([]),
  docx64: z.array(taskWriterFileSchema).optional().default([]),
  enableWebSearch: z.boolean().optional().default(false),
  webSearchQuery: z.string().optional().default(""),
  taskIds: z.array(z.coerce.number().int()).optional().default([]),
  taskDescription: z.string().optional().default(""),
  taskTitle: z.string().optional().default(""),
  userRetrievalTexts: z.array(z.string()).max(20).optional().default([]),
  byokProviderFlags: z.array(byokProviderFlagSchema).optional().default([]),
  existingTaskId: z.number().int().positive().optional(),
  invokeSkills: z.boolean().optional().default(false),
  requestKind: z.enum(["manual", "auto-description", "compose-task", "auto-title"]).optional().default("manual"),
});

export const tasksOutputSchema = z.object({
  tasks: z.array(z.object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
    dueDate: z.string().nullish(),
  })).min(1).max(10),
});

export const boardFormatTasksOutputSchema = tasksOutputSchema.extend({
  tasks: z.array(tasksOutputSchema.shape.tasks.element.extend({
    customFields: z.array(z.object({ fieldId: z.string(), value: z.union([z.string(), z.number()]) })).max(50).optional(),
  })).min(1).max(10),
});

export type TaskWriterRequest = z.infer<typeof taskWriterRequestSchema>;

export class AiFeatureDisabledError extends Error {
  constructor() {
    super("This AI feature is turned off for your team");
    this.name = "AiFeatureDisabledError";
  }
}

export class AutoDescriptionSuggestionsDisabledError extends Error {
  constructor() {
    super("Automatic description suggestions are turned off");
    this.name = "AutoDescriptionSuggestionsDisabledError";
  }
}

export class ProjectAccessError extends Error {
  constructor() {
    super("Project not found or access denied");
    this.name = "ProjectAccessError";
  }
}

export function missingRequiredFields(body: TaskWriterRequest) {
  return !body.projectId || !body.PROMPT;
}

export function projectAccessWhere(userId: UserId, agentId?: AgentId | null, teamScope?: AgentTokenTeamScope | null) {
  return projectContentAccessWhere(userId, agentId, teamScope);
}

function relatedTicketCandidates(
  indexedRows: Promise<Awaited<ReturnType<typeof searchTasks>>>,
  userId: UserId,
  agentId: AgentId | null | undefined,
  teamScope: AgentTokenTeamScope | null | undefined,
  taskIds: TaskId[],
  jev: { projectId: ProjectId; teamId: TeamId | null; draft: JevDuplicateDraft },
) {
  return indexedRows.then(async (found) => {
    const { taskRows: rows } = await authorizeIndexedRows(found, [], { userId, agentId, teamScope });
    const loaded = new Set(taskIds.map(String));
    const candidates = rows.filter((row) => !loaded.has(row.id)).slice(0, TASK_WRITER_RELATED_CANDIDATE_LIMIT) as Array<(typeof rows)[number] & { projectId: ProjectId }>;
    const block = formatRelatedTicketCandidates(candidates);
    const { jevDuplicateHint } = await import("@/lib/ai/jevDuplicateHint");
    const duplicateHint = await jevDuplicateHint({
      draft: jev.draft,
      candidates: candidates.map((row) => ({
        ticketNumber: row.ticketNumber || String(row.uniqueIndex),
        url: taskWriterCandidateUrl({ projectId: row.projectId, uniqueIndex: row.uniqueIndex }),
        title: row.title || "",
        description: row.descriptionText || "",
      })),
      projectId: jev.projectId,
      userId,
      teamId: jev.teamId,
      agentId,
      teamScope,
    });
    return [block, duplicateHint].filter(Boolean).join("\n");
  }).catch((error) => {
    console.error("[ai/task-writer] related candidates failed", error);
    return "<RELATED_TICKET_CANDIDATES>\nunavailable:search_failed Do not invent related tickets. Ask whether this might already exist on the board.\n</RELATED_TICKET_CANDIDATES>";
  });
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function prepareTaskWriterRun(
  body: TaskWriterRequest,
  userId: UserId,
  agentId?: AgentId | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  if (body.existingTaskId != null && body.requestKind !== "compose-task") {
    throw new AiFeatureDisabledError();
  }
  const loadTeamContext = async () => body.requestKind !== "auto-description"
    ? getProjectTeamProviderContext(body.projectId as ProjectId, userId, agentId, teamScope)
    : null;
  const [targetRead, projectRead, teamContextRead] = await Promise.allSettled([
    body.existingTaskId != null
      ? prisma.task.findFirst({
          relationLoadStrategy: "join",
          where: { id: body.existingTaskId, projectId: body.projectId, status: "Normal", project: taskWriteAccessWhere(userId, agentId, teamScope) },
          select: { title: true, description: true, description_: { select: { content: true } } },
        })
      : Promise.resolve(null),
    prisma.project.findFirst({
      where: { id: body.projectId, ...projectAccessWhere(userId, agentId, teamScope) },
      select: { id: true },
    }),
    loadTeamContext(),
  ]);
  if (body.existingTaskId != null) {
    const target = settledValue(targetRead);
    if (!target || !isEmptyComposeTarget(target)) throw new ProjectAccessError();
  }
  if (!settledValue(projectRead)) throw new ProjectAccessError();

  if (body.requestKind === "auto-description") {
    throw new AutoDescriptionSuggestionsDisabledError();
  }

  const aiFeature =
    body.aiMode === "AiTaskWriter" ? "taskWriter" : "writeWithAi";
  const teamContext = settledValue(teamContextRead) as { projectId: ProjectId | null; teamId: TeamId | null; settings: unknown };
  if (!isAiFeatureEnabled(aiFeature, teamContext.settings)) {
    throw new AiFeatureDisabledError();
  }

  const loadBoardLabels = async () => {
    const enabled = body.aiMode === "AiTaskWriter";
    return enabled ? prisma.label.findMany({
      where: { projectId: body.projectId },
      select: { id: true, value: true },
    }) : undefined;
  };
  const loadBoardFormat = async () => {
    const enabled = body.aiMode === "AiTaskWriter";
    const taskTemplatesEnabled = false;
    const [customInstructionsRead, customFieldsRead] = await Promise.allSettled([
      (async () => (enabled || taskTemplatesEnabled) && !body.customInstructions.trim()
        ? (await import("@/app/api/ai/_lib/customInstructions")).loadCustomInstructionText(body.projectId as ProjectId)
        : body.customInstructions)(),
      (async () => enabled
        ? prisma.customField.findMany({
            where: { projectId: body.projectId },
            orderBy: { ranking: "asc" },
            take: 50,
            select: { id: true, name: true, type: true, options: true },
          }) as Promise<TaskWriterCustomFieldDefinition[]>
        : undefined)(),
    ]);
    return {
      boardFormatEnabled: enabled,
      taskTemplatesEnabled,
      customInstructions: settledValue(customInstructionsRead),
      customFieldDefinitions: settledValue(customFieldsRead),
    };
  };
  const [selectedRead, boardLabelsRead, boardFormatRead, skillResolutionRead] = await Promise.allSettled([
    (async () => selectTaskWriterModel({
      sourceSelected: body.sourceSelected,
      modelSelected: body.modelSelected,
      modelOptionId: body.modelOptionId,
      byokProviderFlags: body.byokProviderFlags,
      projectId: body.projectId as ProjectId,
      userId,
      feature: "task-writer",
      aiFeature,
      teamContext,
      taskWriterAgentId: agentId,
      teamScope,
    }))(),
    loadBoardLabels(),
    loadBoardFormat(),
    (async () => resolveSkills(body.PROMPT, {
      userId, agentId, teamScope,
      projectId: body.projectId as ProjectId,
    }))(),
  ]);
  const selected = settledValue(selectedRead);
  const boardLabels = settledValue(boardLabelsRead);
  const { boardFormatEnabled, taskTemplatesEnabled, customInstructions, customFieldDefinitions } = settledValue(boardFormatRead);
  const skillResolution = settledValue(skillResolutionRead);
  const brainTools = boardLabels
    ? await import("@/lib/ai/taskWriterBrainLabels")
    : null;
  const brainLabels = boardLabels ? brainTools?.brainLabelsFromBoard(boardLabels) ?? null : null;
  const urgencyTools = body.aiMode === "AiTaskWriter"
    ? await import("@/lib/ai/taskWriterUrgency")
    : null;
  const urgentNote = urgencyTools?.noteIsUrgent(urgencyTools.taskWriterUserNote(body)) ?? false;
  const composeSkillsEnabled = body.requestKind === "compose-task" && body.invokeSkills;
  if (composeSkillsEnabled) {
    const [description, ...retrievalTexts] = await Promise.all(
      [body.taskDescription, ...body.userRetrievalTexts].map((text) => resolveSkills(
        text,
        { userId, agentId, teamScope, projectId: body.projectId as ProjectId },
        async () => skillResolution.skills,
      )),
    );
    body = { ...body, taskDescription: description.cleanedText, userRetrievalTexts: retrievalTexts.map((result) => result.cleanedText) };
  }
  const effectivePrompt = composeSkillsEnabled ? skillResolution.cleanedText : skillResolution.cleanedText || body.PROMPT;
  const boardResearchEnabled = body.aiMode === "AiTaskWriter";
  const retrievalQuery = boardResearchEnabled
    ? buildTaskWriterRetrievalQuery({
        prompt: effectivePrompt,
        userRetrievalTexts: body.userRetrievalTexts,
      })
    : effectivePrompt;
  const primaryTaskIds = body.taskIds.slice(0, 1);
  const relatedTaskIds = body.taskIds.slice(1);
  const jevDuplicate = {
    projectId: body.projectId as ProjectId,
    teamId: teamContext.teamId,
    draft: {
      title: body.taskTitle?.trim() || (body.taskDescription || effectivePrompt).replace(/<[^>]*>/g, " ").trim().slice(0, 80) || "New task",
      description: body.taskDescription || effectivePrompt,
    },
  };
  const ticketSearch = boardResearchEnabled
    ? searchTasks({
        searchQuery: retrievalQuery,
        projectIds: [body.projectId],
        excludeStatuses: ["Deleted", "Archive"],
        topK: 50,
      })
    : null;
  const boardMetadata = boardResearchEnabled
    ? loadTaskWriterBoardMetadata(body.projectId as ProjectId, customFieldDefinitions, boardLabels, { userId, agentId, teamScope }).catch((error) => {
        console.error("[ai/task-writer] board vocabulary failed", error);
        return null;
      })
    : Promise.resolve(null);
  const [
    currentTaskContext,
    relatedTaskContext,
    semanticContext,
    relatedCandidates,
    styleExamples,
    boardVocabulary,
    uploadedDocumentContext,
    boardTemplates,
    usageTaskId,
  ] = await Promise.all([
    loadCurrentTaskContext(primaryTaskIds, userId, agentId, {
      projectId: body.projectId, teamScope, fullTicketContext: true,
    }),
    loadCurrentTaskContext(relatedTaskIds, userId, agentId, {
      role: "related",
      projectId: body.projectId, teamScope, fullTicketContext: true,
    }),
    retrieveTaskWriterContext({
      principal: { userId, agentId, teamScope },
      projectId: body.projectId as ProjectId,
      prompt: retrievalQuery,
      aiMode: body.aiMode,
      taskIds: body.taskIds,
      reserveCommentBudget: boardResearchEnabled,
      taskSearch: ticketSearch ?? undefined,
    }),
    ticketSearch
      ? relatedTicketCandidates(ticketSearch, userId, agentId, teamScope, body.taskIds as TaskId[], jevDuplicate)
      : Promise.resolve(""),
    boardResearchEnabled
      ? boardMetadata.then((board) => loadTaskWriterStyleExamples(body.projectId as ProjectId, { userId, agentId, teamScope }, board?.sections)).catch((error) => {
          console.error("[ai/task-writer] style examples failed", error);
          return "";
        })
      : Promise.resolve(""),
    boardMetadata.then((board) => board?.vocabulary ?? ""),
    Promise.resolve(
      createDocumentAttachmentSummary([...body.pdfs64, ...body.docx64])
    ),
    prisma.taskTemplate.findMany({
      where: { projectId: body.projectId },
      orderBy: { updatedAt: "desc" },
      take: BOARD_TEMPLATE_LIMIT,
      select: { name: true, title: true, descriptionHtml: true },
    }),
    resolveAiUsageTaskId({
      taskId: primaryTaskIds[0],
      projectId: body.projectId,
      userId,
      agentId, teamScope,
    }),
  ]);
  const retrievedContext = formatTaskWriterRetrievedContext({
    currentTaskContext,
    relatedContext: [relatedTaskContext, semanticContext]
      .filter(Boolean)
      .join("\n\n"),
    relatedCandidates,
    styleExamples,
    boardVocabulary,
  });
  const authoringStyle = createTaskAuthoringStyle(boardFormatEnabled, true, taskTemplatesEnabled);
  const boardResearchRules = renderPrompt("task-writer-board-research-web-old-structure-rules");
  const { instructions: baseInstructions, input } = createTaskWriterPromptParts({
    aiMode: body.aiMode,
    customInstructions,
    boardTemplates,
    modelSelected: selected.modelId,
    taskIds: body.taskIds,
    taskDescription: body.taskDescription,
    taskTitle: body.taskTitle,
    retrievedContext,
    uploadedDocumentContext,
    input: effectivePrompt,
    authoringStyle,
  });
  const researchInstructions = boardResearchEnabled
      ? createTaskWriterSystemPromptTemplate(
          `${authoringStyle}\n\n${boardResearchRules}`
        )
      : null;
  const splitTasks = body.requestKind === "compose-task" && body.aiMode === "AiTaskWriter";
  const fixedInstructions = researchInstructions ?? baseInstructions;
  let suffix = skillResolution.systemPromptAddition ? `\n\n${skillResolution.systemPromptAddition}` : "";
  suffix += `\n\n${renderPrompt("inline-agent-images")}`;
  if (composeSkillsEnabled && skillResolution.skills.length) {
    suffix += "\n\nFor this New Task request, the invoked skill templates are the user's explicit writing instructions for the task description, not source material about the task. Apply their requested wording and formatting to the saved description. They take precedence over default writing style and default section structure, but not board custom instructions or matching board templates. Preserve source fidelity, safety and tool-use policy, media placeholders, and the required title, HTML or structured tasks output contract and property markers.";
  }
  if (boardLabels) {
    suffix += "\n\nChoose the existing label for the project the ticket is about, not a dependency or a project mentioned only as a comparison. Use only the board's provided label IDs; never invent a label, use a name as an ID, or fall back to the first label. If the project is unclear or ambiguous, suggest no project label. Preserve applicable existing generic labels. For HTML put comma-separated IDs in <span id=\"ai-generated-task-tags\" style=\"display:none\">. For structured tasks put each ticket's own IDs in its labelIds array; use an empty array when none apply.";
    if (brainLabels && brainTools) suffix += `\n\n${brainTools.taskWriterBrainRule(brainLabels)}`;
  }
  if (customFieldDefinitions?.length) {
    suffix += `\n\n${renderPrompt("task-writer-custom-fields-output")}`;
  }
  if (splitTasks) {
    suffix += "\n\nFor this New Task request, replace the single HTML output contract with the structured tasks object. Return 1 to 10 tasks, each with a plain-text title and HTML description. Split only when the user's note clearly requests several separate, independently deliverable tasks (for example search focus, CSV export, and a typo fix). Keep sub-steps, acceptance criteria, and implementation details of one deliverable together in exactly one task, even for a long note. If uncertain, return one task. If more than 10 independent tasks are requested, return only the first 10 in request order. Preserve the board's style and all source details within each task; do not invent tasks. Do not include the title in the description.";
  }
  if (body.aiMode === "AiTaskWriter") {
    suffix += `\n\n${TASK_WRITER_RESEARCH_REQUEST_RULE}`;
  }
  if (body.aiMode === "AiTaskWriter") {
    suffix += `\n\n${renderPrompt("task-writer-duplicate-check-rule")}`;
  }
  const dueDateEnabled = body.requestKind === "compose-task" && body.aiMode === "AiTaskWriter";
  const dueDateContext = dueDateEnabled ? taskWriterDateContext(body.timeZone) : null;
  if (dueDateContext) {
    suffix += `\n\n${taskWriterDueDateInstructions(dueDateContext)}`;
    if (splitTasks) suffix += "\nFor structured tasks, put each task's own date in that task's dueDate field instead of a marker, and leave it null when that task has no deadline.";
  }
  if (body.aiMode === "AiTaskWriter") {
    suffix += `\n\n${renderPrompt("task-writer-output-language")}`;
  }
  let ticketTypeEnabled = false;
  if (body.aiMode === "AiTaskWriter") {
    suffix += `\n\n${TASK_WRITER_TICKET_TYPE_RULE}`;
    if (body.requestKind === "compose-task" && body.existingTaskId == null) {
      ticketTypeEnabled = true;
      suffix += `\n\n${TASK_WRITER_TICKET_TYPE_MARKER}`;
    }
  }
  if (body.aiMode === "AiTaskWriter") {
    suffix += `\n\n${renderPrompt("task-writer-short-style-rule")}`;
  }
  const instructions = await cachedInstructionsForUser(userId, {
    modelId: selected.modelId,
    fixed: fixedInstructions,
    suffix,
  });
  const files = [...body.images64, ...body.pdfs64, ...body.docx64];
  const messages = [
    {
      role: "user" as const,
      content: createTaskWriterUserContent(input, files),
    },
  ];
  const allowedImgSrcs =
    body.aiMode === "AiTaskWriter" ? extractImgSrcs(body.taskDescription) : null;

  const baseTasksSchema = customFieldDefinitions?.length ? boardFormatTasksOutputSchema : tasksOutputSchema;
  const tasksSchema = boardLabels ? baseTasksSchema.extend({
    tasks: z.array(baseTasksSchema.shape.tasks.element.extend({ labelIds: z.array(z.string()).optional() })).min(1).max(10),
  }) : baseTasksSchema;

  return {
    aiFeature,
    selected,
    splitTasks,
    instructions,
    messages,
    allowedImgSrcs,
    validateDraft: true,
    skills: skillResolution.skills,
    composeSkillsEnabled,
    usageTaskId,
    dueDateContext,
    ticketTypeEnabled,
    customFieldDefinitions,
    boardLabelIds: boardLabels?.map((label) => label.id),
    brainLabels,
    urgentNote,
    tasksSchema,
  };
}

async function loadTaskWriterBoardMetadata(projectId: ProjectId, customFields?: TaskWriterCustomFieldDefinition[], boardLabels?: { id: string; value: string | null }[], principal?: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal) {
  const project = await prisma.project.findFirst({
    relationLoadStrategy: "join",
    where: { id: projectId, ...(principal?.teamScope != null ? projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope) : {}) },
    select: {
      title: true,
      description: true,
      ...(boardLabels === undefined ? { labels: { select: { value: true } } } : {}),
      section: {
        where: { deleted: false },
        select: { section_title: true, isDone: true },
        orderBy: { ranking: "asc" },
      },
    },
  });
  if (!project) return null;
  const labelRows = boardLabels ?? (project as { labels?: { value: string | null }[] }).labels ?? [];
  const vocabulary = formatBoardVocabulary({
    customFields,
    labels: boardLabels?.map(({ id, value }) => ({ id, name: value ?? "" })),
    projectTitle: project.title,
    projectDescription: project.description,
    sectionTitles: project.section.map((row) => row.section_title),
    labelNames: labelRows
      .map((row) => row.value)
      .filter((value): value is string => Boolean(value)),
  });
  return { vocabulary, sections: project.section };
}

async function loadTaskWriterStyleExamples(projectId: ProjectId, principal?: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal, loadedSections?: DoneColumnInput[]) {
  const sections = loadedSections ?? await prisma.section.findMany({
    where: { projectId, deleted: false },
    select: { section_title: true, isDone: true },
  });
  const doneTitleSet = doneColumnTitles(sections);
  const doneSectionTitles = sections
    .filter((section) => doneTitleSet.has(section.section_title.trim().toLowerCase()))
    .map((section) => section.section_title);
  if (doneSectionTitles.length === 0) return "";

  const tasks = await prisma.task.findMany({
    where: {
      projectId,
      ...(principal?.teamScope != null ? { project: projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope) } : {}),
      status: "Normal",
      section: { in: doneSectionTitles },
    },
    orderBy: { updatedAt: "desc" },
    take: TASK_WRITER_STYLE_EXAMPLE_LIMIT,
    select: {
      projectId: true,
      uniqueIndex: true,
      ticketNumber: true,
      title: true,
      description: true,
      section: true,
    },
  });

  return formatStyleExamples(
    tasks.map((task) => ({
      projectId: task.projectId as ProjectId,
      uniqueIndex: task.uniqueIndex,
      ticketNumber: task.ticketNumber,
      title: task.title,
      descriptionText: task.description,
      section: task.section,
    }))
  );
}
