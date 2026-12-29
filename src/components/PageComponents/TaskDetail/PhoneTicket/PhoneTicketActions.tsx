import { Plus, Sparkles } from "lucide-react";
import { useSetRecoilState } from "@/lib/state";
import { showCreateTaskModalAtom } from "@/store";
import { PRESS_FEEDBACK } from "@/lib/configs/general.config";
import { ArchiveNotificationIcon } from "@/lib/IconsLocal";
import { useGlobalUIState } from "@/components/ProviderGlobal/useGlobalUIState";
import useArchiveAndNavigate from "@/hooks/Task Detail/useArchiveAndNavigate";
import RemindMeTaskDetail from "../TaskOptions/RemindMeTaskDetail";

const ACTION = `${PRESS_FEEDBACK} flex h-11 min-w-11 items-center justify-center whitespace-nowrap rounded-lg [.ht-square-corners_&]:rounded-[4px] text-content touch-manipulation`;
const ICON_BUTTON = `${ACTION} w-11 text-white-black`;

export function PhoneTicketInboxActions() {
  const { navigateToNextTask } = useArchiveAndNavigate();
  return (
    <div
      data-phone-ticket-inbox-actions
      className="mb-2 flex h-11 items-center gap-2 text-text-light-gray"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="[&>button]:m-0 [&>button]:h-11 [&>button]:min-w-11 [&>button]:gap-2">
        <RemindMeTaskDetail color="#95999E" hoverText="#95999E" navigateToNextTask={navigateToNextTask}>
          <span>Snooze</span>
        </RemindMeTaskDetail>
      </div>
      <button type="button" onClick={() => navigateToNextTask(true, true)} className={`${ACTION} min-w-0 flex-1 gap-2`}>
        <ArchiveNotificationIcon height={18} width={18} show={true} color="rgb(35, 131, 226)" />
        <span className="truncate">Remove notification</span>
      </button>
    </div>
  );
}

export default function PhoneTicketActions() {
  const setCreateTaskModal = useSetRecoilState(showCreateTaskModalAtom);
  const { openAIChatInterface } = useGlobalUIState();

  return (
    <div data-phone-ticket-actions className="flex shrink-0 items-center" onClick={(event) => event.stopPropagation()}>
      <button type="button" aria-label="Ask AI" onClick={openAIChatInterface} className={ICON_BUTTON}>
        <Sparkles size={20} strokeWidth={1.75} className="text-hypertasks-ai-purple" aria-hidden="true" />
      </button>
      <button type="button" aria-label="New task" onClick={() => setCreateTaskModal({ show: true })} className={ICON_BUTTON}>
        <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
