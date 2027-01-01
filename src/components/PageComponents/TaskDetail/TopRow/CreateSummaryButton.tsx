import { useCommentToAiChat } from "@/hooks/MultiPages/AIChat/useCommentToAiChat";
import { useTaskContext } from '@/lib/contexts/TaskDetail/TaskProvider';
import React from 'react'
import AIWriterButton from "@/components/Common/AIWriterButton";
import WriteWithAiMark from "@/components/Common/WriteWithAiMark";

const CreateSummaryButton = () => {
    const { setEditMode, currentTask } = useTaskContext();
    const { editTicketWithAi } = useCommentToAiChat();

    const openDescriptionAi = () => {
        setEditMode('description-ai');
    }

    return (
            <div className="space-y-3 mb-2 group transition-colors duration-150">
              <AIWriterButton
                  id="description-ai-writer-button"
                  tooltipText="Ai Description Writer"
                  onToggle={openDescriptionAi}
                  text={<WriteWithAiMark />}
                  className="in-data-phone-ticket-text:-my-3 in-data-phone-ticket-text:flex in-data-phone-ticket-text:size-11 in-data-phone-ticket-text:items-center in-data-phone-ticket-text:justify-end"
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
