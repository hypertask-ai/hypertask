import { HTPR_8173_DESCRIPTION_INLINE_DRAFTS_FLAG } from "@/lib/flags/definitions/htpr-8173-description-inline-drafts";
import { useFlag } from "@/hooks/useFlag";
import { useCommentToAiChat } from "@/hooks/MultiPages/AIChat/useCommentToAiChat";
import { useTaskContext } from '@/lib/contexts/TaskDetail/TaskProvider';
import React from 'react'
import AIWriterButton from "@/components/Common/AIWriterButton";

const CreateSummaryButton = () => {
    const { setEditMode, currentTask } = useTaskContext();
    const descriptionInlineDrafts = useFlag(HTPR_8173_DESCRIPTION_INLINE_DRAFTS_FLAG);
    const { editTicketWithAi } = useCommentToAiChat();

    const openDescriptionAi = () => {
        if (descriptionInlineDrafts) {
            setEditMode('description-ai');
        } else {
            void editTicketWithAi(currentTask!.id);
        }
    }

    return (
            <div className="space-y-3 mb-2 group transition-colors duration-150">
              <AIWriterButton
                  id="description-ai-writer-button"
                  tooltipText="Ai Description Writer"
                  onToggle={openDescriptionAi}
              />
            </div>
        )
}

export default CreateSummaryButton

export const AI_TASK_WRITER_EVENT = 'ai-task-writer-trigger';

export interface AITaskWriterEventDetail {
    targetId: string;
    prompt: string;
}

export const triggerAITaskWriter = (targetId: string, prompt: string) => {
    const event = new CustomEvent(AI_TASK_WRITER_EVENT, {
        detail: { targetId, prompt }
    });
    window.dispatchEvent(event);
};
