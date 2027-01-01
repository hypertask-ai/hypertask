import { Plus } from "lucide-react";
import { useSetRecoilState } from "@/lib/state";
import { showCreateTaskModalAtom } from "@/store";
import { PRESS_FEEDBACK } from "@/lib/configs/general.config";
import { ArchiveNotificationIcon } from "@/lib/IconsLocal";
import { IconoirChat } from "@/components/Common/IconoirIcons";
import CommandDoorButton from "@/components/Common/CommandDoorButton";
import { useGlobalUIState } from "@/components/ProviderGlobal/useGlobalUIState";
import useHypertasksRecoilStates from "@/hooks/RecoilRoot/useHypertasksRecoilStates";
import useArchiveAndNavigate from "@/hooks/Task Detail/useArchiveAndNavigate";
import MarkTaskAsDone from "../TaskOptions/MarkTaskAsDone";
import RemindMeTaskDetail from "../TaskOptions/RemindMeTaskDetail";
import ShareTaskButton from "../TaskOptions/ShareTaskButton";

const ACTION = `${PRESS_FEEDBACK} flex size-11 shrink-0 items-center justify-center text-white-black touch-manipulation`;

export default function PhoneTicketActions({ inInbox }: { inInbox: boolean }) {
  const setCreateTaskModal = useSetRecoilState(showCreateTaskModalAtom);
  const { openAIChatInterface } = useGlobalUIState();
  const { toggleShowCommands } = useHypertasksRecoilStates();
  const { markAsDone, navigateToNextTask } = useArchiveAndNavigate();

  return (
    <div
      data-phone-ticket-actions
      className="-mx-2 mt-1 flex h-11 items-center justify-between [&>div]:size-11 [&>div]:shrink-0 [&>div]:bg-transparent [&_svg]:size-5"
      onClick={(event) => event.stopPropagation()}
    >
      <button type="button" aria-label="Ask AI" onClick={openAIChatInterface} className={ACTION}>
        <IconoirChat size={20} strokeWidth={1.75} />
      </button>
      <CommandDoorButton className={ACTION} onClick={() => toggleShowCommands()} />
      <button type="button" aria-label="New task" onClick={() => setCreateTaskModal({ show: true })} className={ACTION}>
        <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {inInbox && (
        <>
          <div className="[&>button]:m-0 [&>button]:size-full">
            <RemindMeTaskDetail color="#95999E" hoverText="#95999E" navigateToNextTask={navigateToNextTask} />
          </div>
          <button type="button" aria-label="Remove notification" onClick={() => navigateToNextTask(true, true)} className={ACTION}>
            <ArchiveNotificationIcon height={20} width={20} show={true} color="rgb(35, 131, 226)" />
          </button>
        </>
      )}
      <ShareTaskButton />
      <MarkTaskAsDone markAsDone={markAsDone} />
    </div>
  );
}
