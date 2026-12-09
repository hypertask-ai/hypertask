import type { TAiMode } from "@/models/AI_Task_writer_model";
import type { ILabel, IUser, IAgent } from "@/models/model";

const CONTEXT_HISTORY_LIMIT = 3;

export function buildTaskWriterContext({
  aiMode, projectLabels, projectSections, projectAssignees, additionalContext,
}: {
  aiMode: TAiMode;
  projectLabels?: ILabel[];
  projectSections?: { id?: number; section_title?: string }[];
  projectAssignees?: (IUser | IAgent)[];
  additionalContext?: string;
}) {
  const parts: string[] = [];
  if (aiMode === "AiTaskWriter") {
    parts.push(
      `Output format: Use HTML elements with these IDs for structured data (omit if not specified):
- h1#ai-generated-task-title: task title
- span#ai-generated-task-priority: priority_index 0-4 (0=None, 1=Urgent, 2=High, 3=Medium, 4=Low)
- span#ai-generated-task-estimate: estimate_index 0-7 (0=None, 2=XS, 3=S, 4=M, 5=L, 6=XL)
- span#ai-generated-task-tags: comma-separated label IDs that clearly apply to this task based on its content. Be conservative: include a tag only when you are confident it genuinely fits, omit anything only loosely or topically related, and prefer fewer high-confidence tags. Usually one or two is enough; rarely more than three. When unsure about a tag, leave it off.
- span#ai-generated-task-status: section_id (number) when user specifies status/column
- span#ai-generated-task-assignees: comma-separated assignee IDs only when the user clearly names an available assignee
- span#ai-generated-task-due-date: due date as YYYY-MM-DD only when the user specifies one
- span#ai-generated-task-start-date: start date as YYYY-MM-DD only when the user specifies one
- Put every inferred property into ONE combined "Proposed properties: ..." paragraph that is the LAST element of the entire output (e.g. <p>Proposed properties: Priority <strong>High</strong>, Size <strong>S</strong><span id="ai-generated-task-priority" style="display:none">2</span><span id="ai-generated-task-estimate" style="display:none">3</span></p>). Never print a property line anywhere else in the body.`
    );
    if (projectLabels && projectLabels.length > 0) {
      const labelsStr = projectLabels
        .map((l) => `{id: "${l.id}", value: "${l.value ?? ""}"}`)
        .join(", ");
      parts.push(
        `Available tags for this project (use these exact IDs in ai-generated-task-tags). Choose only the few that clearly apply to this task; this is a menu to pick sparingly from, not a checklist to fill: [${labelsStr}]`
      );
    }
    if (projectSections && projectSections.length > 0) {
      const sectionsStr = projectSections
        .map((s) => `{id: ${s.id}, section_title: "${s.section_title ?? ""}"}`)
        .join(", ");
      parts.push(
        `Available status/columns for this project (use these exact id values in ai-generated-task-status): [${sectionsStr}]`
      );
    }
    if (projectAssignees && projectAssignees.length > 0) {
      const assignees = projectAssignees.map((assignee) => ({
        id: assignee.id,
        displayName: assignee.displayName ?? "",
      }));
      parts.push(
        `Available assignees for this project (use these exact id values in ai-generated-task-assignees): ${JSON.stringify(assignees)}`
      );
    }
  }
  if (additionalContext) parts.push(additionalContext);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export function buildConversationPrompt(
  prompt: string,
  responseHistory: { userPrompt: string; aiResponse: string; attachments?: unknown[] }[],
  currentResponseIndex: number,
  aiResponse: string,
  requestAttachments: unknown[],
) {
  let finalPrompt = prompt;
  if (responseHistory.length > 0) {
    const recentHistory = responseHistory.slice(-CONTEXT_HISTORY_LIMIT);
    const contextString = recentHistory
      .map((item, index) => {
        const exchangeNum = responseHistory.length - recentHistory.length + index + 1;
        const attachmentInfo = item.attachments && item.attachments.length > 0
          ? `\n[${item.attachments.length} image(s) attached]`
          : '';
        return `[Exchange ${exchangeNum}]
                User Input: ${item.userPrompt}${attachmentInfo}
                AI Response: ${item.aiResponse}`;
      })
      .join('\n\n');

    const contextResponse = currentResponseIndex >= 0
      ? responseHistory[currentResponseIndex].aiResponse
      : aiResponse;

    const currentExchangeNum = currentResponseIndex >= 0
      ? currentResponseIndex + 1
      : responseHistory.length;

    const currentAttachmentInfo = requestAttachments.length > 0
      ? `\n[${requestAttachments.length} image(s) attached]`
      : '';

    finalPrompt = `CONVERSATION HISTORY:
        ${contextString}

        CURRENT ACTIVE RESPONSE [Exchange ${currentExchangeNum}]:
        ${contextResponse}

        NEW USER REQUEST [Exchange ${responseHistory.length + 1}]:
        ${prompt}${currentAttachmentInfo}`;
  }
  return finalPrompt;
}
