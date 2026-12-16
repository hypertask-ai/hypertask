import React, { useContext, useMemo } from "react";
import CommentAndAssignees from "./CommentAndAssignees";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { Circle, Inbox } from "lucide-react";
import UserAvatar from "@/components/Common/UserAvatar";
import { useRecoilState } from "@/lib/state";
import { currentUserAtom } from "@/store";
import SubtaskCount from "./SubtaskCount";
import { TBoardSubtaskSetting } from "@/models/Views/model";
import HTCButton from "../../TaskDetail/TaskOptions/HTCButton";
import { IAgent, IProject, ITask, IUser } from "@/models/model";
import { useFlag } from "@/hooks/useFlag";
import { cn } from "@/utils/undoActions/helperFuncs";
import { HTPR_7339_AGENT_PULSE_DOT_FLAG } from "@/lib/flags/definitions/htpr-7339-agent-pulse-dot";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";
import { stackFaces, useCardAgentStatus, type CardAgentStatus } from "@/lib/agentStatus/cardStatus";
import AgentStatusDot from "@/lib/agentStatus/AgentStatusDot";
import { agentStatusDotMode, type AgentStatusDotMode } from "@/lib/agentStatus/dot";
import { useMinuteClock } from "@/lib/agentStatus/minuteClock";
import type { AgentStep } from "@/lib/agentStatus/chip";

const AGENT_STEP_DOT: Partial<Record<AgentStep, string>> = {
  working: "bg-[var(--color-pull-request-green)]",
  "in review": "bg-[var(--color-card-age-warn)]",
};

const AgentDot = ({ pulse, mode, step }: { pulse: boolean; mode: AgentStatusDotMode | null; step: AgentStep }) => {
  if (pulse) {
    return mode ? <AgentStatusDot mode={mode} className="absolute -bottom-px -right-px" /> : null;
  }
  const tone = AGENT_STEP_DOT[step];
  return tone ? (
    <span data-testid="agent-dot" data-step={step} className={cn("absolute -bottom-px -right-px h-2 w-2 rounded-full", tone)} />
  ) : null;
};

interface ITaskTopRow {
  task: ITask;
  project?: IProject;
  updateActiveItemAndItemInView: (task: ITask) => void;
  setShowAssignModal: React.Dispatch<React.SetStateAction<boolean>>;
  toggleDelete: () => void;
  countNotifications?: number;
  assignees: IUser[];
  agentAssignees: IAgent[];
  ticketNumber: string;
  notifications: any;
  _count: any;
  eHandler: () => void;
  countSubtasks: number;
  subTaskSetting?: TBoardSubtaskSetting;
  markTaskAsDone: () => void;
  hover: boolean;
  archiveNotificationCallback: () => void;
  handleStarTask: () => void;
  staleClock?: React.ReactNode;
}
const TaskTopRow: React.FC<ITaskTopRow> = ({
  task,
  project,
  updateActiveItemAndItemInView,
  setShowAssignModal,
  assignees,
  agentAssignees,
  countNotifications,
  ticketNumber,
  notifications,
  _count,
  eHandler,
  countSubtasks,
  subTaskSetting,
  hover,
  staleClock,
}) => {
  const updateTaskFocus = updateActiveItemAndItemInView;
  const taskSaved =
    (task.savedContent?.length ?? 0) > 0 ||
    (task._count?.savedContent ?? 0) > 0;
  const hasNotifications = useMemo(() => {
    if (countNotifications && countNotifications > 0) return true;
    else return false;
  }, [countNotifications]);

  const [_, _setCurrentUser] = useRecoilState(currentUserAtom);

  const isMbl = useContext(MobileViewContext);

  const htcButtonCallback = () => updateTaskFocus(task);
  const agentPulseDot = useFlag(HTPR_7339_AGENT_PULSE_DOT_FLAG);
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);
  const agentStatus = useCardAgentStatus(task, project);
  const agentMinute = useMinuteClock(Boolean(task.agentStatus));
  const agentDotMode = agentPulseDot && agentStatus && task.agentStatus
    ? agentStatusDotMode(task.agentStatus.at, agentStatus.step, agentMinute)
    : null;
  const faces = stackFaces(assignees, agentAssignees, agentStatus?.agentName);
  const unread = notifications?.length > 0 && notifications[0]?.seen === false;
  const stackAvatars: React.ReactNode[] = [];
  const stackFace = (key: string, status: CardAgentStatus | null, avatar: React.ReactNode) => (
    <span key={key} className={cn("relative flex shrink-0", stackAvatars.length > 0 && "ml-[-8px]")}>
      {avatar}
      {status ? <AgentDot pulse={agentPulseDot} mode={agentDotMode} step={status.step} /> : null}
    </span>
  );
  for (const assignee of faces.users) {
    stackAvatars.push(stackFace(`user-${assignee.id}`, null,
      <UserAvatar alt={assignee.displayName} name={assignee.displayName} photoURL={assignee.photoURL} size={20} title={assignee.displayName} />)
    );
  }
  for (const agent of faces.agents) {
    const status = agent.displayName === agentStatus?.agentName ? agentStatus : null;
    stackAvatars.push(stackFace(`agent-${agent.id}`, status,
      <UserAvatar agentId={agent.id} alt={status ? status.text : `Assigned agent: ${agent.displayName}`}
        name={agent.displayName} photoURL={agent.photoURL} size={20} title={status ? status.text : agent.displayName} />)
    );
  }
  const statusAgentAssigned = faces.agents.some((agent) => agent.displayName === agentStatus?.agentName);
  if (agentPulseDot && agentStatus && agentDotMode && !statusAgentAssigned) {
    stackAvatars.push(stackFace("agent-status", agentStatus,
      <UserAvatar alt={agentStatus.text} name={agentStatus.agentName} size={20} title={agentStatus.text} />)
    );
  }

  const showsSavedDot = taskSaved && !hasNotifications;
  const showsSubtaskCount = subTaskSetting !== "None" && countSubtasks > 0;
  const showsCommentCount = Boolean(_count && _count > 0);
  const showsAvatars = stackAvatars.length > 0;
  const hasVisibleContent = Boolean(
      showsSavedDot ||
      ticketNumber ||
      hasNotifications ||
      showsSubtaskCount ||
      showsCommentCount ||
      staleClock ||
      showsAvatars,
  );

  if (!hasVisibleContent) return null;

  return (
    <>
      <div className="flex gap-1 flex-wrap basis-full items-center [&>div.h-labelComponent]:!h-4 [&>div.h-labelComponent]:!px-0">
        <span className="flex flex-grow gap-1 items-center relative">
          {showsSavedDot ? (
            <Circle size={7} className="fill-current text-[#FFCB33] w-new-notification relative" strokeWidth={1.75} fill="currentColor"/>
          ) : (
            <></>
          )}
          <p className="task-ticket-id font-medium text-micro sm:text-micro leading-4 text-text-light-gray uppercase text-left">{`${ticketNumber}`}</p>
        </span>

        {lightningDoorEnabled ? (
          <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
            {isMbl || hover ? (
              <HTCButton isKanban={true} htcButtonCallback={htcButtonCallback} />
            ) : null}
          </div>
        ) : isMbl ? (
          <></>
        ) : (
          <div className="relative flex h-4 w-[14px] shrink-0 items-center justify-center">
            {hover && <HTCButton isKanban={true} htcButtonCallback={htcButtonCallback} />}
          </div>
        )}
        {hasNotifications && (
            <span
              role="button"
              aria-label={unread ? "New in your inbox" : "Also in your inbox"}
              title={unread ? "New in your inbox" : "Also in your inbox"}
              data-testid="card-inbox-flag"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                eHandler();
              }}
              className={cn("flex h-4 items-center cursor-pointer", unread ? "text-[var(--color-rich-text-link)]" : "text-text-light-gray")}
            >
              <Inbox size={12} strokeWidth={1.75} />
            </span>
        )}
        <SubtaskCount
          countSubTask={countSubtasks}
          currentSetting={subTaskSetting}
          compact
        />
        <CommentAndAssignees
          commentCount={_count}
          notifications={notifications}
          compact
        />
        {staleClock}

        {stackAvatars.length > 0 && (
            <div
              data-testid="card-avatar-stack"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                updateActiveItemAndItemInView(task);
                setShowAssignModal(true);
              }}
              className="flex items-center"
            >
              {stackAvatars}
            </div>
        )}
      </div>
    </>
  );
};

export default TaskTopRow;
