import {
  buildTaskWriterAutoDraftPrompt,
  resolveCreateTaskWriterOpening,
  resolveTaskWriterDescription,
} from "@/lib/ai/taskWriterAutoDraft";
import type {
  ITaskWriterAttachment,
  ITaskWriterProperties,
} from "@/models/AI_Task_writer_model";
import type { IForm, TFormKey } from "@/models/CreateTaskModalModels/model";
import type { IAgent, IUser } from "@/models/model";

type HandleFormChange = (key: TFormKey, value: unknown) => void;

export interface PendingCreateTaskUpload {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  failed: boolean;
  seen: boolean;
}

export const startAiStepTimer = () =>
  typeof performance !== "undefined" ? performance.now() : null;

export const readAiStepMs = (startedAt: number | null) =>
  startedAt === null || typeof performance === "undefined" ? null : performance.now() - startedAt;

export function resolveCreateTaskWriterSeed(
  editorHtml: string | undefined,
  formValues: IForm,
  seedPrompt: string | undefined,
) {
  const taskWriterDescription = resolveTaskWriterDescription(editorHtml, formValues.description);
  const autoDraftPrompt = buildTaskWriterAutoDraftPrompt({
    title: formValues.title,
    description: taskWriterDescription,
    board: formValues.currentProject?.title,
    status: formValues.status,
    assignees: formValues.assignees,
    tags: formValues.tags,
    priority: formValues.priority,
    estimate: formValues.estimate,
    dueDate: formValues.dueDate,
    startDate: formValues.startDate,
  });
  return {
    taskWriterDescription,
    taskWriterOpening: resolveCreateTaskWriterOpening(seedPrompt, autoDraftPrompt),
  };
}

export function listAssignableMembers(
  board: { members?: { user: IUser }[]; owner?: IUser; boardAgents?: IAgent[] } | undefined,
): (IUser | IAgent)[] {
  const options: (IUser | IAgent)[] = [
    ...(board?.members?.map(({ user }) => user) ?? []),
    ...(board?.owner ? [board.owner] : []),
    ...(board?.boardAgents ?? []),
  ];
  return Array.from(new Map(options.map((assignee) => [String(assignee.id), assignee])).values());
}

export function applyTaskWriterProperties(
  props: ITaskWriterProperties | undefined,
  handleChange: HandleFormChange,
) {
  if (props?.priority) handleChange("priority", props.priority);
  if (props?.estimate) handleChange("estimate", props.estimate);
  if (props?.tags) handleChange("tags", props.tags);
  if (props?.status) handleChange("status", { ...props.status, position: props.status.position ?? "top" });
  if (props?.assignees) handleChange("assignees", props.assignees);
  if (props?.dueDate) handleChange("dueDate", props.dueDate);
  if (props?.startDate) handleChange("startDate", props.startDate);
}

export function applyChangedFormProperties(current: IForm, next: IForm, handleChange: HandleFormChange) {
  for (const key of ["priority", "estimate", "tags", "assignees", "dueDate", "startDate", "status"] as const) {
    if (next[key] !== current[key]) handleChange(key, next[key]);
  }
}

const shortDate = (date: Date) => date.toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function describeMobileCreateForm(
  { title, status, priority, assignees, tags, dueDate, estimate, startDate }: IForm,
  description: string,
  openingSectionId: number | undefined,
  hasOpenedClassicForm: boolean,
) {
  const assigneeNames = assignees.map((assignee) => assignee.displayName).join(", ");
  const properties = [
    status?.sectionTitle && status.sectionId !== openingSectionId ? `Section: ${status.sectionTitle}` : undefined,
    priority?.Priority_Value ? `Priority: ${priority.Priority_Value}` : undefined,
    assignees.length ? `Assignee: ${assigneeNames}` : undefined,
    tags?.length ? `Labels: ${tags.map((tag) => tag.value).join(", ")}` : undefined,
    dueDate ? `Due: ${shortDate(dueDate)}` : undefined,
    estimate?.estimate_full_value ? `Size: ${estimate.estimate_full_value}` : undefined,
    startDate ? `Start: ${shortDate(startDate)}` : undefined,
  ].filter((value): value is string => Boolean(value));
  const formTitle = title.trim() || undefined;
  return {
    assigneeLabel: assignees.length ? assigneeNames : "Assign",
    formSummary:
      hasOpenedClassicForm && (formTitle || description || properties.length > 0)
        ? { title: formTitle, description: description || undefined, properties }
        : undefined,
  };
}

export const toFormAttachments = (attachments: ITaskWriterAttachment[] | undefined) =>
  attachments?.map(({ file: { name, size, type }, preview }, id) => ({
    id,
    file: { name, size, type, source: preview },
  })) ?? [];
