import { toErrorMessage } from "@/lib/api/errorMessage";
import type { TaskId, UserId } from "@/lib/ids";
import { readTaskWriterSkills, TASK_WRITER_SKILLS_HEADER, MAX_SKILL_INPUT_LENGTH, type TaskWriterSkills } from "./taskWriterSkills";
import { inlineAgentImages as embedAgentImages, imageEmbeddingOptOut, creationScreenshotCandidates, guaranteeCreationScreenshots } from "@/lib/media/inlineAgentImages";
import type { TaskWriterCustomFieldValue } from "@/lib/ai/taskWriterCustomFields";
import { isBrowserRenderableImage } from "@/lib/media/browserRenderableImage";
import type { IProject, ITask } from "@/models/model";
import { getJson } from "@/lib/httpClient";
import { taskWriterRoute } from "@/lib/constants/APIRouteConstants";
import { buildTaskWriterRequestScope } from "./taskWriterBoardContext";
import { deriveCurrentBoardBilling } from "@/lib/deriveCurrentBoardBilling";
import { extractTaskProperties, extractTitleAndDescription } from "@/utils/aiWriterUtils";
import { escapeHtml } from "@/utils/htmlEscape";
import { extractTaskWriterMedia, extractTaskWriterPromptMedia, createTaskWriterMediaTokenFactory, restoreTaskWriterMedia, stripTaskWriterMediaTokens } from "./taskWriterMedia";
import type { AnchoredComposeMention, ComposeTaskMention, TaskWriterMentionExtraction } from "./taskWriterMentions";
import { startCreateTaskUpload, bindCreateTaskUploads, createTaskUploadById, retryCreateTaskUpload } from "@/lib/createTaskAttachmentUploads";
import createNewTaskGloballyAPIHandler from "@/utils/api/global/apiHelpers/createTaskGloballycontroller";
import { getActiveFiltersFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { getNewTaskViewDefaults } from "@/utils/helperFunctions/Views/NewTaskViewDefaults";
import { isBugsColumn, readTaskWriterTicketType, ticketTypeSection, TICKET_TYPE_HEADER, type TaskWriterTicketType } from "@/lib/ai/taskWriterTicketType";
import { describeTaskWriterFailure, describeTaskWriterStreamFailure } from "@/utils/helperFunctions/describeTaskWriterFailure";

const AUTO_MODEL_OPTION_ID = "auto";

export function composeTaskBoardId(
  url: string,
  previousBoard: string | undefined,
  lastUsedBoards: Record<number, number>,
): number | undefined {
  const location = new URL(url, "https://hypertask.local");
  if (location.pathname === "/project" || location.pathname.startsWith("/project/")) {
    const board = location.searchParams.get("id") ?? location.pathname.match(/\/project\/(?:project-)?(\d+)/)?.[1];
    if (board && /^\d+$/.test(board) && Number(board) > 0) return Number(board);
  }
  const previous = previousBoard?.split("|&|")[0].match(/^project-(\d+)$/)?.[1];
  if (previous && Number(previous) > 0) return Number(previous);
  return Object.entries(lastUsedBoards).sort((a, b) => b[1] - a[1])
    .map(([id]) => Number(id)).find((id) => Number.isInteger(id) && id > 0);
}

export function composeTaskAssistantMessage(ticket: string, writerFailed = false, filledExistingTask = false, batch?: { tasks: ITask[]; failedTitles: string[] }, writerFailureReason?: string, followup?: string): string {
  const enrichment = followup ? `<p>${escapeHtml(followup).replace(/\n/g, "<br>")}</p>` : "";
  if (batch && (batch.tasks.length > 1 || batch.failedTitles.length)) {
    const links = batch.tasks.map((task) => `<li><a href="/detail/project-${task.projectId}/${task.uniqueIndex}">${escapeHtml(task.ticketNumber ?? `TASK-${task.uniqueIndex}`)}: ${escapeHtml(task.title ?? "")}</a></li>`).join("");
    const failures = batch.failedTitles.length
      ? `<p>Could not save these tasks. Only the linked tickets were saved:</p><ul>${batch.failedTitles.map((title) => `<li>${escapeHtml(title)}</li>`).join("")}</ul>` : "";
    return `<p>I ${filledExistingTask ? "saved" : "created"} ${batch.tasks.length} tickets from your note.</p><ul>${links}</ul>${failures}${enrichment}`;
  }
  const greeting = `I ${filledExistingTask ? "filled in" : "created"} ${ticket} from your note. Want me to refine it? I can tighten the title, add acceptance criteria or split it into sub-tasks.`;
  return writerFailed
    ? writerFailureReason
      ? `${greeting}\n\nThe task writer was unavailable: ${writerFailureReason.trim().replace(/[.!?]*$/, ".")} I kept your original text as the title and description.`
      : `${greeting}\n\nThe task writer was unavailable, so I kept your original text as the title and description.`
    : greeting + enrichment;
}

function stripWriterMarkers(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll('[id^="ai-generated-task-"]').forEach((element) => element.remove());
  return doc.body.innerHTML;
}

function writerProperties({ priority, estimate }: Pick<ReturnType<typeof extractTaskProperties>, "priority" | "estimate">) {
  return { ...(priority?.priority_index ? { writerPriority: priority } : {}), ...(estimate?.estimate_index ? { writerEstimate: estimate } : {}) };
}

export type ComposeTaskStage = "Reading past tickets" | "Understanding the context" | "Writing the ticket" | "Saving the ticket";

export type ComposeTaskTraceScope = { traceId: number };

export type ComposeTaskTrace = {
  begin: (taskWriterMs: number | null) => ComposeTaskTraceScope | null;
  complete: (result: "task_detail" | "error", scope: ComposeTaskTraceScope | null) => boolean;
};

export async function createComposedTask({
  text, files, project, userId, existingTaskId, onProgress, viewProject, fields, explainWriterFailure, inlineAgentImages = false,
  applyWriterProperties = false, invokeSkills = false, writerModel, trace, mentions,
}: {
  text: string; files: File[]; project: IProject; userId: UserId | number; existingTaskId?: number;
  writerModel?: { id: string; source: string };
  mentions?: (ComposeTaskMention | AnchoredComposeMention)[];
  invokeSkills?: boolean;
  inlineAgentImages?: boolean;
  applyWriterProperties?: boolean;
  trace?: ComposeTaskTrace;
  onProgress?: (stage: ComposeTaskStage) => void;
  viewProject?: IProject;
  explainWriterFailure?: boolean;
  fields?: Partial<Pick<Parameters<typeof createNewTaskGloballyAPIHandler>[0], "tags" | "assignees" | "priority" | "estimate">>;
}): Promise<{ task: ITask; writerFailed: boolean; writerFailureReason?: string; skills?: TaskWriterSkills; tasks: ITask[]; failedTitles: string[]; traceScope: ComposeTaskTraceScope | null }> {
  const measureAiSteps = trace !== undefined;
  let defaults = existingTaskId ? null : await getJson(`/api/tasks/createGlobally?projectId=${encodeURIComponent(String(project.id))}&position=top`);
  if (!existingTaskId && !defaults?.sectionId) throw new Error("This board has no column to create a task in.");
  const uploads = await Promise.all(files.map(async (file) => {
    let upload = startCreateTaskUpload(file);
    if (createTaskUploadById(upload.id)?.status === "upload-failed") {
      retryCreateTaskUpload(upload.id);
      upload = startCreateTaskUpload(file);
    }
    const { url } = await upload.promise;
    return { fileName: file.name, url, mimeType: file.type };
  }));
  const nextMediaToken = createTaskWriterMediaTokenFactory(text, ...uploads.flatMap(({ url, fileName }) => [url, fileName]));
  const mentionTools = mentions?.length ? await import("./taskWriterMentions") : null;
  const mentionExtraction: TaskWriterMentionExtraction = mentionTools && mentions
    ? mentionTools.extractTaskWriterMentions(text, mentions)
    : { text, tokens: [], activeMentions: [], legend: "" };
  const noteText = mentionExtraction.text;
  const mentionLegend = mentionExtraction.tokens.length ? `\n\n${mentionExtraction.legend}` : "";
  const optedOut = inlineAgentImages && imageEmbeddingOptOut(text);
  const promptMedia = !inlineAgentImages ? extractTaskWriterPromptMedia(noteText, nextMediaToken) : { html: noteText, media: [] };
  const draftDescription = `<p>${escapeHtml(promptMedia.html).replace(/\n/g, "<br>")}</p>` +
    uploads.map(({ url, fileName, mimeType }) => !optedOut && isBrowserRenderableImage(mimeType, fileName)
      ? `<p><img src="${escapeHtml(url)}" alt="${escapeHtml(fileName)}"></p>`
      : `<p><a href="${escapeHtml(url)}">${escapeHtml(fileName)}</a></p>`).join("");
  const uploadMedia = extractTaskWriterMedia(embedAgentImages(draftDescription, { enabled: inlineAgentImages, instructions: text, attachments: uploads }), nextMediaToken);
  const media = { html: uploadMedia.html, media: [...promptMedia.media, ...uploadMedia.media] };
  let skills: TaskWriterSkills | undefined;
  let writerFailureReason: string | undefined;
  let drafts: ({ title: string; description: string; writerDueDate?: string; writerLabelIds?: string[]; customFields?: TaskWriterCustomFieldValue[]; ticketType?: TaskWriterTicketType } & Partial<ReturnType<typeof writerProperties>>)[] = [];
  const writerTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const writerStartedAt = measureAiSteps && typeof performance !== "undefined" ? performance.now() : 0;
  let writerMs: number | null = null;
  let writerThrew = false;
  try {
    onProgress?.("Reading past tickets");
    const savedModelId = writerModel?.id ?? project.ai_custom_instructions?.[0]?.model_selected ?? undefined;
    const savedSource = writerModel?.source ?? project.ai_custom_instructions?.[0]?.source_selected ?? undefined;
    const response = await fetch(taskWriterRoute, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...buildTaskWriterRequestScope(project, deriveCurrentBoardBilling(project)),
        PROMPT: `Write a task title and description from this note in the board's style.\n\n${media.html}${mentionLegend}`,
        userRetrievalTexts: [text],
        customInstructions: project.ai_custom_instructions?.[0]?.customInstruction ?? "",
        ...(savedSource ? { sourceSelected: savedSource } : {}),
        ...(savedModelId ? { modelSelected: savedModelId } : { modelOptionId: AUTO_MODEL_OPTION_ID }),
        aiMode: "AiTaskWriter",
        requestKind: "compose-task",
        ...(invokeSkills ? { invokeSkills } : {}),
        timeZone: writerTimeZone,
        ...(existingTaskId ? { existingTaskId } : {}),
        images64: uploads.filter((file) => isBrowserRenderableImage(file.mimeType, file.fileName)),
        taskDescription: media.html,
      }),
    });
    if (!response.ok) {
      if (response.status === 402) {
        const refusal = await response.clone().json().catch((error: unknown) => {
          console.warn("[compose-task] Could not read the plan limit response", error instanceof Error ? error.name : "unknown");
          return null;
        });
        if (refusal?.code === "PLAN_LIMIT_REACHED") {
          throw Object.assign(new Error(toErrorMessage(refusal, "Could not create this ticket")), { status: 402, code: refusal.code });
        }
      }
      if (explainWriterFailure) writerFailureReason = await describeTaskWriterFailure(response);
      throw new Error("Task writer unavailable");
    }
    let html = "";
    if (onProgress && response.body) {
      onProgress("Understanding the context");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let receivedText = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value.length) continue;
          html += decoder.decode(value, { stream: true });
          if (!receivedText && html.includes("<")) {
            receivedText = true;
            onProgress("Writing the ticket");
          }
        }
        html += decoder.decode();
      } finally {
        reader.releaseLock();
      }
    } else {
      html = await response.text();
    }
    const typedWriter = response.headers?.get(TICKET_TYPE_HEADER) === "enabled";
    const writerLabels = response.headers?.get("X-Task-Writer-Labels") === "enabled";
    if (/^event:\s*(?:error|done)\b/m.test(html)) {
      if (explainWriterFailure) writerFailureReason = describeTaskWriterStreamFailure(html) ?? undefined;
      throw new Error("Task writer interrupted");
    }
    if (response.headers?.get("content-type")?.includes("application/json")) {
      const output = JSON.parse(html);
      if (!Array.isArray(output.tasks) || !output.tasks.length) throw new Error("Task writer returned no tickets");
      drafts = output.tasks.slice(0, 10).map((draft: { title: string; description: string; dueDate?: string; labelIds?: string[]; customFields?: TaskWriterCustomFieldValue[] }) => {
        if (typeof draft?.title !== "string" || !draft.title.trim() ||
            typeof draft.description !== "string" || !draft.description.trim()) {
          throw new Error("Task writer returned an incomplete ticket");
        }
        const typed = typedWriter ? readTaskWriterTicketType(draft.description) : null;
        const written = applyWriterProperties ? extractTaskProperties(typed ? typed.html : draft.description) : null;
        const body = written ? written.description : typed ? stripWriterMarkers(typed.html) : draft.description;
        return { title: draft.title, description: body,
          ...(writerLabels && Array.isArray(draft.labelIds) ? { writerLabelIds: draft.labelIds } : {}),
          ...(draft.customFields?.length ? { customFields: draft.customFields } : {}),
          ...(written ? writerProperties(written) : {}),
          ...(typed?.type ? { ticketType: typed.type } : {}),
          ...(response.headers?.get("X-Task-Writer-Due-Date") === "enabled" && draft.dueDate ? { writerDueDate: draft.dueDate } : {}),
        };
      });
    } else {
      const fieldDraft = html.includes("ai-generated-task-custom-fields")
        ? (await import("@/lib/ai/taskWriterCustomFields")).readTaskWriterCustomFields(html) : null;
      const fieldHtml = fieldDraft?.html ?? html;
      const typed = typedWriter ? readTaskWriterTicketType(fieldHtml) : null;
      const written = extractTitleAndDescription(typed ? typed.html : fieldHtml);
      if (!written.title || !written.description.trim()) throw new Error("Task writer returned an incomplete ticket");
      const writerDueDate = response.headers?.get("X-Task-Writer-Due-Date") === "enabled"
        ? new DOMParser().parseFromString(html, "text/html").getElementById("ai-generated-task-due-date")?.textContent?.trim() || undefined
        : undefined;
      drafts = [{ title: written.title, description: written.description,
        ...(writerLabels ? { writerLabelIds: new DOMParser().parseFromString(html, "text/html").getElementById("ai-generated-task-tags")?.textContent?.split(",").map((id) => id.trim()).filter(Boolean) ?? [] } : {}),
        ...(Array.isArray(fieldDraft?.customFields) && fieldDraft.customFields.length ? { customFields: fieldDraft.customFields } : {}), ...(writerDueDate ? { writerDueDate } : {}), ...(typed?.type ? { ticketType: typed.type } : {}),
        ...(applyWriterProperties ? writerProperties(extractTaskProperties(html)) : {}) }];
    }
    drafts = drafts.map((draft, index) => {
      let body = restoreTaskWriterMedia(draft.description, media.media, drafts.length === 1 || Boolean(existingTaskId && index === 0));
      if (optedOut) body = body.replace(/<img\b[^>]*>/gi, "");
      if (inlineAgentImages && /<img\b/i.test(body)) {
        const doc = new DOMParser().parseFromString(body, "text/html");
        const sources = new Set<string>();
        let duplicate = false;
        doc.querySelectorAll("img[src]").forEach((image) => {
          const src = image.getAttribute("src")!;
          if (sources.has(src)) { image.remove(); duplicate = true; }
          sources.add(src);
        });
        if (duplicate) body = doc.body.innerHTML;
      }
      for (const file of uploads) {
        if ((optedOut || !isBrowserRenderableImage(file.mimeType, file.fileName)) && !body.includes(file.url)) {
          body += `<p><a href="${escapeHtml(file.url)}">${escapeHtml(file.fileName)}</a></p>`;
        }
      }
      const mediaTitle = stripTaskWriterMediaTokens(draft.title) || text.trim();
      const restoredTitle = mentionTools && mentionExtraction.tokens.length
        ? mentionTools.resolveTaskWriterTitle(mediaTitle, mentionExtraction.tokens, text)
        : mediaTitle;
      const restoredDescription = mentionExtraction.tokens.length
        ? mentionTools?.restoreTaskWriterMentions(body, mentionExtraction.tokens) ?? body
        : body;
      return { ...draft, title: restoredTitle, description: restoredDescription };
    });
    skills = readTaskWriterSkills(response.headers?.get(TASK_WRITER_SKILLS_HEADER));
  } catch (error) {
    if ((error as { code?: string })?.code === "PLAN_LIMIT_REACHED") throw error;
    writerThrew = true;
  } finally {
    if (measureAiSteps && typeof performance !== "undefined") {
      writerMs = performance.now() - writerStartedAt;
    }
  }
  if (writerThrew) {
    if (trace) trace.complete("error", trace.begin(writerMs));
    throw new Error(`The task writer failed. Your note is still here. Try again.${writerFailureReason ? ` ${writerFailureReason}` : ""}`);
  }
  if (drafts.length === 1) {
    drafts = [{
      ...drafts[0],
      description: guaranteeCreationScreenshots(drafts[0].description, {
        instructions: text,
        attachments: creationScreenshotCandidates(uploads, text),
      }),
    }];
  }
  if (existingTaskId && drafts.length > 1) {
    defaults = await getJson(`/api/tasks/createGlobally?projectId=${encodeURIComponent(String(project.id))}&position=top`);
    if (!defaults?.sectionId) throw new Error("This board has no column to create a task in.");
  }
  const traceScope = trace ? trace.begin(writerMs) : null;
  const failCreate = (error: unknown): never => {
    trace?.complete("error", traceScope);
    throw error;
  };
  onProgress?.("Saving the ticket");
  const filters = !existingTaskId && viewProject?.id === project.id
    ? getActiveFiltersFromProject(viewProject) : undefined;
  const viewDefaults = filters?.addedFilters.length ? getNewTaskViewDefaults(filters) : undefined;
  const taskFields = { assignees: [], ...fields };
  if (viewDefaults) {
    const tags = [...(taskFields.tags ?? []), ...(viewDefaults.tags ?? [])];
    if (tags.length) taskFields.tags = tags.filter((tag, index) => tags.findIndex((other) => other.id === tag.id) === index);
    const assignees = [...taskFields.assignees, ...viewDefaults.assignees];
    taskFields.assignees = assignees.filter((person, index) => assignees.findIndex((other) => other.id === person.id) === index);
    if (taskFields.priority == null && viewDefaults.priority) taskFields.priority = viewDefaults.priority;
    if (taskFields.estimate == null && viewDefaults.estimate) taskFields.estimate = viewDefaults.estimate;
  }
  const tasks: ITask[] = [];
  const failedTitles: string[] = [];
  for (const [index, draft] of drafts.entries()) {
    const fillsExistingTask = Boolean(existingTaskId && index === 0);
    const writerFields = fillsExistingTask ? {} : {
      ...(taskFields.priority == null && draft.writerPriority ? { priority: draft.writerPriority } : {}),
      ...(taskFields.estimate == null && draft.writerEstimate ? { estimate: draft.writerEstimate } : {}),
    };
    let placement = defaults;
    const typedSection = !existingTaskId && isBugsColumn(defaults, project.section ?? project.sections)
      ? ticketTypeSection(draft.ticketType, project.section ?? project.sections) : null;
    if (typedSection) {
      try {
        const top = await getJson(`/api/tasks/createGlobally?projectId=${encodeURIComponent(String(project.id))}&sectionId=${encodeURIComponent(String(typedSection.id))}&position=top`);
        if (top?.sectionId === typedSection.id && top.ranking) placement = { ...top, section: typedSection.title };
      } catch (error) {
        console.warn("[compose-task] Could not resolve the typed section placement", error instanceof Error ? error.name : "unknown");
      }
    }
    try {
      const created = await createNewTaskGloballyAPIHandler({
        userId, projectId: project.id, projectIdentifier: project.uniqueIdentifier ?? "TASK",
        title: draft.title, ...{ description: draft.description },
        sectionId: placement?.sectionId, section_title: placement?.section,
        ranking: placement?.ranking, ...taskFields, ...writerFields, requestKind: "compose-task",
        ...(fillsExistingTask ? { existingTaskId } : {}),
        ...(draft.writerLabelIds?.length ? { writerLabelIds: draft.writerLabelIds } : {}),
        ...(draft.customFields?.length ? { customFields: draft.customFields } : {}),
        ...(draft.writerDueDate ? { writerDueDate: draft.writerDueDate, writerTimeZone } : {}),
      }, traceScope);
      const task = created?.resposne?.newTask;
      if (created?.error || !task?.id) {
        const failure = created?.ErrorMessage;
        const body = (failure as { response?: { data?: unknown } } | undefined)?.response?.data ?? failure;
        if ((body as { code?: string } | undefined)?.code === "PLAN_LIMIT_REACHED") {
          throw Object.assign(new Error(toErrorMessage(body, "Could not create this ticket")), body);
        }
        throw new Error("Couldn’t create the task. Your note is still here. Try again.");
      }
      tasks.push(task);
      bindCreateTaskUploads(task.id, files);
    } catch (error) {
      if ((error as { code?: string })?.code === "PLAN_LIMIT_REACHED") {
        if (!tasks.length) failCreate(error);
        failedTitles.push(...drafts.slice(index).map((remaining, offset) => offset === 0
          ? `${remaining.title}: ${toErrorMessage(error, "Could not create this ticket")}`
          : remaining.title));
        break;
      }
      if (drafts.length === 1 || fillsExistingTask) failCreate(error);
      failedTitles.push(draft.title);
    }
  }
  if (!tasks.length) failCreate(new Error("Couldn’t create the tasks. Your note is still here. Try again."));
  return { task: tasks[0], writerFailed: false, ...(skills ? { skills } : {}), tasks, failedTitles, traceScope };
}

export async function requestComposeSkillFollowup(taskId: TaskId | number, skills: TaskWriterSkills, originalInput: string): Promise<{ questions: string[]; followup: string } | null> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch("/api/ai/task-questions", {
          method: "POST", credentials: "include", signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ taskId, kind: "new-ticket", skillFollowup: { skills, originalInput: originalInput.slice(0, MAX_SKILL_INPUT_LENGTH) } }),
        });
        if (!response.ok) return null;
        const data = await response.json();
        if (typeof data.followup !== "string" || !data.followup.trim() || data.followup.length > 12000 ||
            !Array.isArray(data.questions) || !data.questions.every((question: unknown) => typeof question === "string")) return null;
        return { followup: data.followup.trim(), questions: data.questions.slice(0, 4) };
      })(),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => { resolve(null); controller.abort(); }, 30000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
