import { Plus, Sparkles } from "lucide-react";
import { useSetRecoilState } from "@/lib/state";
import { showCreateTaskModalAtom } from "@/store";
import { PRESS_FEEDBACK } from "@/lib/configs/general.config";
import { ArchiveNotificationIcon } from "@/lib/IconsLocal";
import { useGlobalUIState } from "@/components/ProviderGlobal/useGlobalUIState";
import useArchiveAndNavigate from "@/hooks/Task Detail/useArchiveAndNavigate";
import RemindMeTaskDetail from "../TaskOptions/RemindMeTaskDetail";

const ACTION = `${PRESS_FEEDBACK} flex h-11 min-w-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg [.ht-square-corners_&]:rounded-[4px] text-content touch-manipulation`;
const FILLED = `${ACTION} bg-newcomment-well text-white-black`;

function InboxActions() {
  const { navigateToNextTask } = useArchiveAndNavigate();
  return (
    <>
      <div className="[&>button]:m-0 [&>button]:h-11 [&>button]:min-w-11 [&>button]:gap-2">
        <RemindMeTaskDetail color="#95999E" hoverText="#95999E" navigateToNextTask={navigateToNextTask}>
          <span>Snooze</span>
        </RemindMeTaskDetail>
      </div>
      <button type="button" onClick={() => navigateToNextTask(true, true)} className={`${ACTION} min-w-0 flex-1`}>
        <ArchiveNotificationIcon height={18} width={18} show={true} color="rgb(35, 131, 226)" />
        <span className="truncate">Remove notification</span>
      </button>
    </>
  );
}

export default function PhoneTicketActions({ inInbox }: { inInbox: boolean }) {
  const setCreateTaskModal = useSetRecoilState(showCreateTaskModalAtom);
  const { openAIChatInterface } = useGlobalUIState();
  const width = inInbox ? "shrink-0" : "flex-1";

  return (
    <div
      data-phone-ticket-actions
      className="mb-2 flex h-11 items-center gap-2 text-text-light-gray"
      onClick={(event) => event.stopPropagation()}
    >
      {inInbox && <InboxActions />}
      <button type="button" aria-label="Ask AI" onClick={openAIChatInterface} className={`${FILLED} ${width}`}>
        <Sparkles size={18} strokeWidth={1.75} className="text-hypertasks-ai-purple" aria-hidden="true" />
        {!inInbox && "Ask AI"}
      </button>
      <button type="button" aria-label="New task" onClick={() => setCreateTaskModal({ show: true })} className={`${FILLED} ${width}`}>
        <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
        {!inInbox && "New task"}
      </button>
    </div>
  );
}
