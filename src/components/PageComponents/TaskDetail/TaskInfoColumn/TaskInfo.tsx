import {
  customFieldRailRows,
  type CustomFieldValueEdits,
} from "@/lib/taskDetail/rightColumnFields";
import React, {
  Suspense,
  useContext,
  useState,
} from "react";
import { useRecoilState } from "@/lib/state";
import {
  AssigneeCard,
  ClickableSpan,
  LocalRightSideInfo,
  QuietAddLink,
  TaskInfoColumnContainer,
  TaskInfoLabel,
  TaskInfoRow,
  TaskInfoValue,
} from "@/components/PageComponents/TaskDetail/MainPageComponents";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import useCopyURL from "@/hooks/General/useCopyURL";
import AssigneesContainer from "../AssigneesContainer";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import Tooltip from "@/components/Common/Tooltip";
import PriorityLabelComponent from "@/components/Modals/TaskPriority/PriorityLabelComponent";
import TaskLabelComponent from "@/components/Modals/CreateLabel/TaskLabelComponent";
import { ITaskLabel, ITaskPullRequest } from "@/models/model";
import RelatedTaskLabel from "./RelatedTaskLabel";
import { useProjectQuery } from "@/hooks/General/useProjectQuery";
import {
  ArrowRight,
  CornerLeftUp,
  GitMerge,
  GitPullRequest,
  TriangleAlert,
} from "lucide-react";
import DueDateLabel from "@/components/Labels/DueDateLabel";
import PhoneTicketFields from "../PhoneTicket/PhoneTicketFields";
import SubTaskLink from "../TopRow/SubtaskLink";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import TaskTime, { useTimerNow } from "./TaskTime";
import { cn } from "@/utils/undoActions/helperFuncs";
import { showCommandsAtom } from "@/store";
import { CommandMode } from "@/models/enums";
import { RECURRENCE_LABELS, type RecurrenceRule } from "@/lib/recurrence";
import { useGetAllMembersForAssign } from "@/hooks/MultiPages/useGetMembersForAssignees";
import CyclePicker from "@/components/Modals/CyclePicker";
import { derivePullRequestDisplayState } from "@/lib/pullRequests/githubPullRequests";
import { pullRequestBadgeByState } from "@/components/PageComponents/TaskDetail/pullRequestBadge";
import {
  buildRelationSections,
  buildRightColumnFields,
  deriveStaleness,
  estimateSizeLabel,
  placeBelowTitle,
  type ICustomField,
  type ICustomFieldValue,
  type ITaskInfoContainer,
} from "./taskInfoHelpers";
import { customFieldInputKeyDown, nextSectionForTask, useCustomFieldRowState, useCustomFieldSelections, useWaitingOnRail } from "./useTaskInfoLogic";

const TaskInfo = (props: ITaskInfoContainer) => {
  const {
    dynamicTopValue,
    showAssignModal,
    slugs,
    _parsedTask,
    sectionsForProjectTQ,
    toggleDueDate,
    toggleEstimateModal,
    toggleLabelModal,
    toggleMoveModal,
    toggleMoveToBoardModal,
    togglePriorityModal,
    estimate_,
    priority_,
    currentTask,
    labelsFromTQ,
    moveTaskToNextColumn,
    removeRelationHandler,
    toggleModal,
    followers,
    updateWaitingOn,
    updateCycle,
  } = props;
  const { cachedLayout, serverTaskSeed, embedded } = useTaskContext();
  const phoneTicketPageOn = useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG);
  const [showCyclePicker, setShowCyclePicker] = useState(false);
  const [, setShowCommands] = useRecoilState(showCommandsAtom);
  const isApple = useDeviceContext();
  const _mbl = useContext(MobileViewContext);
  const { copyTicketNumber } = useCopyURL();
  const { goToProjectShortcut } = useProjectQuery();
  const { data: membersAndOwner } = useGetAllMembersForAssign(
    ["waiting-on-members", currentTask.projectId],
    currentTask.projectId
  );
  const emptySizeLabel = "No size";
  const sizeValue = estimateSizeLabel(estimate_);
  const now = useTimerNow(true, serverTaskSeed?.updatedAt, 60_000);
  const { customEdits, revealedFieldId, recordCustomValue, openAddField, onEditEnded: onCustomFieldEditEnded } = useCustomFieldSelections({
    taskId: currentTask.id,
    openers: { dueDate: () => toggleDueDate(), cycle: () => setShowCyclePicker(true), priority: () => togglePriorityModal(), size: () => toggleEstimateModal(), tags: () => toggleLabelModal() },
  });
  const { filled, emptyFieldOptions } = buildRightColumnFields({ task: currentTask, labelsFromTQ, priority: priority_, size: sizeValue, customEdits });
  const { waitingOnUser, waitingOnAge, waitingOnIsOverdue, pullRequests, openWaitingOnPicker, clearWaitingOn } = useWaitingOnRail({
    taskId: currentTask.id,
    waitingOnUserId: currentTask.waitingOnUserId,
    waitingOnSetAt: currentTask.waitingOnSetAt,
    taskPullRequests: currentTask.pullRequests,
    membersAndOwner,
    now,
    updateWaitingOn,
  });
  const { inColumnDays, lastCommentDays, onBoardDays, staleLevel } =
    deriveStaleness(currentTask, now);
  const idRow = currentTask?.ticketNumber && (
    <TaskInfoRow>
      <>
        <LocalRightSideInfo
          onClick={() => copyTicketNumber(currentTask.ticketNumber ?? "")}
          title="ID"
          left={0}
          bottom={-40}
          tooltipText="Copy task ID"
          key={"ID"}
          KeyCombination={[isApple ? "CMD" : "CTRL", "SHIFT", "I"]}
        />

        <TaskInfoValue
          onClick={() => copyTicketNumber(currentTask.ticketNumber ?? "")}
          className={cn(_mbl ? "text-white-black" : "w-full cursor-pointer", "group w-full")}
        >
          <ClickableSpan
            className="task-ticket-id"
            title={currentTask.ticketNumber.toUpperCase() ?? ""}
          />
          <Tooltip
            portal
            left={0}
            bottom={-40}
            keyCombination={[isApple ? "CMD" : "CTRL", "I"]}
            text={"Copy task title & ID"}
          />
          <Tooltip
            portal
            left={0}
            bottom={-75}
            text="Copy task ID"
            keyCombination={[isApple ? "CMD" : "CTRL", "SHIFT", "I"]}
          />
        </TaskInfoValue>
      </>
    </TaskInfoRow>
  );
  const statusRow = (
    <TaskInfoRow>
      {(() => {
        const next = nextSectionForTask(
          sectionsForProjectTQ,
          currentTask.sectionId
        );

        return (
          <>
            <LocalRightSideInfo
              onClick={toggleMoveModal}
              title="Status"
              left={0}
              bottom={-40}
              tooltipText="Change Status"
              key="Status"
              KeyCombination={["M"]}
            />
            <TaskInfoValue className="w-full">
              <span className="inline-flex max-w-full flex-wrap gap-1.5 items-center">
                <span
                  onClick={toggleMoveModal}
                  className="relative group inline-flex max-w-full min-w-0 cursor-pointer"
                >
                  <Tooltip
                    portal
                    left={0}
                    bottom={-40}
                    text="Change Status"
                    keyCombination={["M"]}
                  />
                  <ClickableSpan title={currentTask?.section ?? ""} />
                </span>
                {next && (
                  <span
                    onClick={() => moveTaskToNextColumn(next)}
                    className="relative group ml-1 inline-block align-text-bottom cursor-pointer"
                  >
                    <ArrowRight
                      size={11}
                      className="mb-[2px] hover:text-white-black"
                     strokeWidth={1.75}/>
                  <Tooltip
                    portal
                    left={0}
                      bottom={-40}
                      text={`Move task to ${next.section_title}`}
                      keyCombination={["SHIFT", "L, →"]}
                    />
                  </span>
                )}
              </span>
            </TaskInfoValue>
          </>
        );
      })()}
    </TaskInfoRow>
  );
  const projectRow = (
    <TaskInfoRow>
      <LocalRightSideInfo
        onClick={() => toggleMoveToBoardModal()}
        title={"Project"}
        left={0}
        bottom={-40}
        tooltipText="Change Project"
        key={"Change Project"}
        KeyCombination={["SHIFT", "M"]}
        className=""
      />

      <TaskInfoValue className="w-full cursor-pointer">
        <span className="inline-flex max-w-full flex-wrap items-center gap-1.5">
          <span
            onClick={() => toggleMoveToBoardModal()}
            className="relative group inline-flex max-w-full min-w-0"
          >
            <Tooltip
              portal
              left={0}
              bottom={-40}
              text="Change Project"
              keyCombination={["SHIFT", "M"]}
            />
            <ClickableSpan title={_parsedTask?.project?.title ?? ""} />
          </span>
          {} {}
          <span
            onClick={() => goToProjectShortcut(_parsedTask.projectId, true)}
            className="relative group inline-block align-text-bottom"
          >
            <CornerLeftUp
              size={11}
              className="mb-[2px] scale-x-[-1] hover:text-white-black"
             strokeWidth={1.75}/>
            <Tooltip
              portal
              left={0}
              bottom={-40}
              text="Go to Project"
              keyCombination={["G", null, "B"]}
            />
          </span>
        </span>
      </TaskInfoValue>
    </TaskInfoRow>
  );
  const details = (
    <TaskInfoColumnContainer
      heightVariant="fit"
      style={
        _mbl
          ? { top: dynamicTopValue }
          : {
              ...placeBelowTitle(dynamicTopValue),
              overflowY: "auto",
              scrollbarGutter: cachedLayout ? "stable" : undefined,
              overscrollBehavior: "contain",
            }
      }
    >
      <AssigneesContainer
        showAssigneeModal={showAssignModal}
        toggleAssigneeModal={toggleModal}
        slugs={slugs}
        currentTask={currentTask}
      />

      {idRow}
      {statusRow}
      {projectRow}

      {(currentTask.waitingOnUserId || (currentTask.waitingOnAgent)) && (
        <TaskInfoRow>
          <LocalRightSideInfo
            onClick={openWaitingOnPicker}
            title="Waiting on"
            left={0}
            bottom={-40}
            tooltipText="Change blocked by person"
            KeyCombination={["B"]}
          />
          <TaskInfoValue
            onClick={openWaitingOnPicker}
            className="cursor-pointer group"
          >
            <span className="inline-flex max-w-full items-center gap-1.5 font-medium text-white-black">
              <span className="truncate">
                {(currentTask.waitingOnAgent?.displayName) || waitingOnUser?.displayName || "Unknown user"}
              </span>
              {waitingOnAge && (
                <span
                  className={cn(
                    "shrink-0",
                    waitingOnIsOverdue
                      ? "text-[var(--color-task-age-hot)]"
                      : "text-text-light-gray"
                  )}
                >
                  · {waitingOnAge}
                </span>
              )}
              <button
                type="button"
                aria-label="Clear blocked by person"
                className="shrink-0 text-text-light-gray hover:text-white-black"
                onClick={clearWaitingOn}
              >
                ✕
              </button>
            </span>
          </TaskInfoValue>
        </TaskInfoRow>
      )}

      {!cachedLayout && <PullRequestRows pullRequests={pullRequests} />}
      {(currentTask.project?.cyclesEnabled || currentTask.cycle) &&
        (filled.cycle || showCyclePicker) && (
        <TaskInfoRow>
          <LocalRightSideInfo
            onClick={() => setShowCyclePicker(true)}
            title="Cycle"
            left={0}
            bottom={-40}
            tooltipText="Set cycle"
            KeyCombination={null}
          />
          <TaskInfoValue
            onClick={() => setShowCyclePicker(true)}
            className="cursor-pointer group"
          >
            <ClickableSpan title={currentTask.cycle ? `Cycle ${currentTask.cycle.number}` : "No cycle"} />
          </TaskInfoValue>
          {showCyclePicker && (
            <CyclePicker
              assignedCycle={currentTask.cycle ?? null}
              closeHandler={() => setShowCyclePicker(false)}
              onChange={updateCycle}
              taskId={currentTask.id}
            />
          )}
        </TaskInfoRow>
      )}

      {filled.dueDate && (
      <TaskInfoRow>
        <LocalRightSideInfo
          onClick={toggleDueDate}
          title="Due date"
          left={0}
          bottom={-40}
          tooltipText="Set due date"
          key={"due date"}
          KeyCombination={["D"]}
        />

        <TaskInfoValue
          onClick={() => toggleDueDate()}
          className="cursor-pointer group"
        >
          <Tooltip
            portal
            left={0}
            bottom={-40}
            text="Set due date"
            keyCombination={["D"]}
          />
          <Suspense fallback={<></>}>
            {currentTask?.dueDate ? (
              <DueDateLabel
                stopPropogation={true}
                flexBasis={false}
                fontWeight={500}
                fontSize={_mbl ? 12 : 13}
                onClick={toggleDueDate}
                dueDate={currentTask?.dueDate}
                isTaskInfo={true}
              />
            ) : (
              <ClickableSpan title="No due date" />
            )}
          </Suspense>
        </TaskInfoValue>
      </TaskInfoRow>
      )}

      {currentTask?.startDate && (
        <TaskInfoRow>
          <LocalRightSideInfo
            onClick={() =>
              setShowCommands({ show: true, mode: CommandMode.SetStartDate })
            }
            title="Start date"
            left={0}
            bottom={-40}
            tooltipText="Set start date"
            key={"start date"}
            KeyCombination={null}
          />
          <TaskInfoValue
            onClick={() =>
              setShowCommands({ show: true, mode: CommandMode.SetStartDate })
            }
            className="cursor-pointer group"
          >
            <Suspense fallback={<></>}>
              <DueDateLabel
                stopPropogation={true}
                flexBasis={false}
                fontWeight={500}
                fontSize={_mbl ? 12 : 13}
                dueDate={currentTask.startDate}
                isTaskInfo={true}
              />
            </Suspense>
          </TaskInfoValue>
        </TaskInfoRow>
      )}

      {currentTask?.recurrence && (
        <TaskInfoRow>
          <LocalRightSideInfo
            onClick={() =>
              setShowCommands({ show: true, mode: CommandMode.SetRecurrence })
            }
            title="Repeats"
            left={0}
            bottom={-40}
            tooltipText="Change repeat"
            key={"repeats"}
            KeyCombination={null}
          />
          <TaskInfoValue
            onClick={() =>
              setShowCommands({ show: true, mode: CommandMode.SetRecurrence })
            }
            className="cursor-pointer group"
          >
            {RECURRENCE_LABELS[currentTask.recurrence as RecurrenceRule] ??
              currentTask.recurrence}
          </TaskInfoValue>
        </TaskInfoRow>
      )}

      {currentTask.id > 0 && (
        <TaskTime
          taskId={currentTask.id}
          ticketId={currentTask.ticketNumber ?? String(currentTask.uniqueIndex)}
          title={currentTask.title}
          timeTrackingEnabled={currentTask.project?.timeTrackingEnabled}
        />
      )}

      {filled.priority && (
      <TaskInfoRow>
        <LocalRightSideInfo
          onClick={togglePriorityModal}
          title="Priority"
          left={0}
          bottom={-40}
          tooltipText="Set priority"
          key={"priority"}
          KeyCombination={["P"]}
        />

        <TaskInfoValue
          onClick={() => togglePriorityModal()}
          className="cursor-pointer group"
        >
          <Tooltip
            portal
            left={0}
            bottom={-40}
            text="Set priority"
            keyCombination={["P"]}
          />
          <Suspense fallback={<></>}>
            {priority_ ? (
              <PriorityLabelComponent
                stopPropogation={false}
                fontSize={_mbl ? 12 : 13}
                priority={priority_}
              />
            ) : (
              <ClickableSpan title="No Priority" />
            )}
          </Suspense>
        </TaskInfoValue>
      </TaskInfoRow>
      )}

      {filled.size && (
      <TaskInfoRow>
        <LocalRightSideInfo
          onClick={toggleEstimateModal}
          title="Task size"
          left={0}
          bottom={-40}
          tooltipText="Set task size"
          key={"task size"}
          KeyCombination={["S"]}
        />

        <TaskInfoValue
          onClick={() => toggleEstimateModal()}
          className="cursor-pointer group"
        >
          <Tooltip
            portal
            left={0}
            bottom={-40}
            text="Set task size"
            keyCombination={["S"]}
          />
          <Suspense fallback={<></>}>
            <ClickableSpan
              title={
                !sizeValue || sizeValue === "-" ? emptySizeLabel : sizeValue
              }
            />
          </Suspense>
        </TaskInfoValue>
      </TaskInfoRow>
      )}

      {filled.tags && (
      <TaskInfoRow alignTop>
        <LocalRightSideInfo
          onClick={toggleLabelModal}
          title="Tags"
          left={0}
          bottom={-40}
          tooltipText="Set tags"
          key={"tags"}
          KeyCombination={["T"]}
        />

        {labelsFromTQ?.length > 0 ? (
          <TaskInfoValue
            onClick={() => toggleLabelModal()}
            className="flex flex-wrap gap-2 cursor-pointer group"
          >
            {labelsFromTQ?.map(
              (taskLabel: ITaskLabel, index: any) =>
                taskLabel.label?.value && (
                  <TaskLabelComponent
                    key={`task-label-${index}`}
                    flexBasis={false}
                    stopPropogation={false}
                    fontSize={_mbl ? 12 : 13}
                    labelValue={taskLabel.label?.value}
                    taskDetail={true}
                  />
                )
            )}
          </TaskInfoValue>
        ) : (
          <TaskInfoValue
            onClick={() => toggleLabelModal()}
            className="text-start cursor-pointer group"
          >
            <ClickableSpan title="No tags" />
            <Tooltip
              portal
              left={0}
              bottom={-40}
              text="Set tags"
              keyCombination={["T"]}
            />
          </TaskInfoValue>
        )}
      </TaskInfoRow>
      )}


      <CustomFieldRows
        task={currentTask}
        revealedFieldId={revealedFieldId}
        customEdits={customEdits}
        onValueSaved={recordCustomValue}
        onEditEnded={onCustomFieldEditEnded}
      />

      {followers.length > 0 && (
        <TaskInfoRow alignTop>
          <TaskInfoLabel>Followers</TaskInfoLabel>
          <TaskInfoValue
            className={_mbl ? "flex flex-row" : "flex flex-col"}
          >
            {followers.length < 1 && (
              <span style={{ color: "#8E9093" }}>The Assignees</span>
            )}
            {followers.length > 0 && (
              <div
                className={`text-white-black ${_mbl
                    ? "py-1 flex flex-row flex-wrap gap-1"
                    : "space-y-3 rounded-[4px]"
                  }`}
              >
                {followers?.map((item, i) => (
                  <AssigneeCard
                    user={item.agent ?? item.user}
                    _mbl={_mbl}
                    projectId={currentTask.projectId}
                    key={i}
                    i={i}
                  />
                ))}
              </div>
            )}
          </TaskInfoValue>
        </TaskInfoRow>
      )}

      {emptyFieldOptions.length > 0 && (
        <QuietAddLink label="Add field" onClick={() => openAddField(emptyFieldOptions)} />
      )}

      {staleLevel !== "none" && (
        <div
          title={`${inColumnDays ?? 0}d in column · ${
            lastCommentDays === null
              ? "no comments yet"
              : `last comment ${lastCommentDays}d ago`
          } · ${onBoardDays ?? 0}d on board`}
          className={cn(
            "flex w-full shrink-0 items-center gap-1.5 text-dense font-medium",
            staleLevel === "hot"
              ? "text-[var(--color-task-age-hot)]"
              : "text-[var(--color-task-age-warn)]"
          )}
        >
          <TriangleAlert size={12} className="shrink-0" />
          <span>
            {inColumnDays ?? 0}d in column ·{" "}
            {lastCommentDays === null
              ? "no comments yet"
              : `${lastCommentDays}d since last comment`}
          </span>
        </div>
      )}

      {!cachedLayout && <TaskRelations currentTask={currentTask} removeRelationHandler={removeRelationHandler} />}
      {cachedLayout && !_mbl && <TaskInfoLateDetails currentTask={currentTask} removeRelationHandler={removeRelationHandler} />}
    </TaskInfoColumnContainer>
  );
  if (!phoneTicketPageOn || !_mbl || embedded) return details;
  return (
    <PhoneTicketFields
      task={currentTask}
      priorityIndex={priority_?.priority_index}
      onStatus={toggleMoveModal}
      onBoard={() => toggleMoveToBoardModal()}
      onPriority={() => togglePriorityModal()}
    >
      <SubTaskLink parentTask={currentTask.parentTask} projectId={currentTask.projectId} />
      {details}
    </PhoneTicketFields>
  );
};

export function TaskInfoLateDetails({ currentTask, removeRelationHandler }: Pick<ITaskInfoContainer, "currentTask" | "removeRelationHandler">) {
  const mobile = useContext(MobileViewContext);
  if (!currentTask.pullRequests?.length && !currentTask.relatedFromTasks?.length && !currentTask.relatedToTasks?.length) return null;
  const content = <>
    <PullRequestRows pullRequests={currentTask.pullRequests ?? []} />
    <TaskRelations currentTask={currentTask} removeRelationHandler={removeRelationHandler} />
  </>;
  return mobile ? <TaskInfoColumnContainer heightVariant="fit">{content}</TaskInfoColumnContainer> : content;
}

function PullRequestRows({ pullRequests }: { pullRequests: ITaskPullRequest[] }) {
  return (
    <>
      {pullRequests.length > 0 && (
        <TaskInfoRow alignTop>
          <TaskInfoLabel>Pull requests</TaskInfoLabel>
          <TaskInfoValue className="flex min-w-0 flex-col gap-1 overflow-hidden">
            {pullRequests.map((pullRequest) => {
              const displayState = derivePullRequestDisplayState(
                pullRequest.lifecycle,
                pullRequest.checkState
              );
              const badge = pullRequestBadgeByState[displayState];
              const PullRequestIcon =
                displayState === "merged" ? GitMerge : GitPullRequest;
              return (
                <a
                  key={pullRequest.id}
                  href={pullRequest.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full max-w-full min-w-0 items-center gap-1.5 overflow-hidden py-0.5"
                  title={pullRequest.title}
                >
                  <PullRequestIcon
                    size={14}
                    strokeWidth={1.8}
                    className="shrink-0"
                    style={{ color: badge.color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-white-black hover:underline">
                    #{pullRequest.number} {pullRequest.repositoryName}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold leading-none"
                    style={{ color: badge.color }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: badge.color }}
                    />
                    {badge.label}
                  </span>
                </a>
              );
            })}
          </TaskInfoValue>
        </TaskInfoRow>
      )}
    </>
  );
}

function TaskRelations({ currentTask, removeRelationHandler }: Pick<ITaskInfoContainer, "currentTask" | "removeRelationHandler">) {
  const relationSections = buildRelationSections(currentTask);

  return (
    <>
      {relationSections.map((section) => (
        <div
          className="flex shrink-0 flex-col items-start w-full gap-2 text-[#8E9093]"
          key={section.title}
        >
          <LocalRightSideInfo
            className="!w-full"
            onClick={() => { }}
            title={section.title}
            left={0}
            bottom={-40}
            tooltipText=""
            key={section.title}
            KeyCombination={[]}
            showTooltip={false}
          />

          <TaskInfoValue className="ml-0 flex flex-col gap-1 group w-full">
            {section.items.map(({ relation, task }) =>
              task ? (
                <RelatedTaskLabel
                  key={`task-relation-${relation.id}`}
                  relationInfo={{
                    title: task.title ?? "",
                    ticketNumber: task.ticketNumber?.toUpperCase() ?? "",
                    id: relation.id,
                    route: `/detail/project-${task.projectId}/${task.uniqueIndex}`,
                  }}
                  onClick={removeRelationHandler}
                />
              ) : null
            )}
          </TaskInfoValue>
        </div>
      ))}
    </>
  );
}


function CustomFieldRows({
  task,
  revealedFieldId,
  customEdits,
  onValueSaved,
  onEditEnded,
}: {
  task: ITaskInfoContainer["currentTask"];
  revealedFieldId: string | null;
  customEdits: CustomFieldValueEdits;
  onValueSaved: (fieldId: number | string, value: string) => void;
  onEditEnded: (fieldId: number | string, savedValue: string) => void;
}) {
  const customFields = task.project?.customFields ?? [];
  const [expanded, setExpanded] = useState(false);
  if (customFields.length === 0) return null;

  const { shown: shownFields, hidden: hiddenFields } = customFieldRailRows(
    customFields,
    task.customFieldValues,
    customEdits,
    revealedFieldId
  );

  const renderField = (field: ICustomField) => {
    const existing = task.customFieldValues?.find(
      (v) => v.fieldId === field.id
    );
    return (
      <CustomFieldRow
        key={field.id}
        field={field}
        existing={existing ?? null}
        taskId={task.id}
        startEditing={String(field.id) === revealedFieldId}
        onSaved={onValueSaved}
        onEditEnded={onEditEnded}
      />
    );
  };

  return (
    <>
      {shownFields.map(renderField)}
      {hiddenFields.length > 0 && !expanded && (
        <TaskInfoRow>
          <LocalRightSideInfo
            onClick={() => setExpanded(true)}
            title="More fields"
            left={0}
            bottom={-40}
            tooltipText="Show hidden fields"
            KeyCombination={[]}
            showTooltip={false}
          />
          <TaskInfoValue
            onClick={() => setExpanded(true)}
            className="cursor-pointer group"
          >
            <ClickableSpan
              title={`+ ${hiddenFields.length} more field${hiddenFields.length === 1 ? "" : "s"}`}
            />
          </TaskInfoValue>
        </TaskInfoRow>
      )}
      {expanded && hiddenFields.map(renderField)}
    </>
  );
}

function CustomFieldRow({
  field,
  existing,
  taskId,
  startEditing: openInEditMode = false,
  onSaved,
  onEditEnded,
}: {
  field: ICustomField;
  existing: ICustomFieldValue | null;
  taskId: number;
  startEditing?: boolean;
  onSaved?: (fieldId: number | string, value: string) => void;
  onEditEnded?: (fieldId: number | string, savedValue: string) => void;
}) {
  const { savedValue, editing, inputValue, setInputValue, inputRef, startEditing, save, cancelEdit } = useCustomFieldRowState({
    field,
    initialValue: existing?.value ?? "",
    taskId,
    openInEditMode,
    onSaved,
    onEditEnded,
  });
  const displayValue = savedValue || null;

  return (
    <TaskInfoRow>
      <LocalRightSideInfo
        onClick={startEditing}
        title={field.name}
        left={0}
        bottom={-40}
        tooltipText={`Set ${field.name}`}
        key={`cf-${field.id}`}
        KeyCombination={[]}
        showTooltip={false}
      />
      <TaskInfoValue
        onClick={!editing ? startEditing : undefined}
        className={!editing ? "cursor-pointer group" : ""}
      >
        {editing ? (
          <CustomFieldInput
            field={field}
            value={inputValue}
            onChange={setInputValue}
            onSave={save}
            onCancel={cancelEdit}
            inputRef={inputRef}
          />
        ) : displayValue !== null ? (
          <ClickableSpan title={displayValue} />
        ) : (
          <ClickableSpan title="Set value…" />
        )}
      </TaskInfoValue>
    </TaskInfoRow>
  );
}

function CustomFieldInput({
  field,
  value,
  onChange,
  onSave,
  onCancel,
  inputRef,
}: {
  field: ICustomField;
  value: string;
  onChange: (v: string) => void;
  onSave: (v: string) => void;
  onCancel: () => void;
  inputRef: React.MutableRefObject<HTMLInputElement | HTMLSelectElement | null>;
}) {
  const baseClass =
    "bg-transparent border-b border-[#8E9093] outline-none text-white-black text-[14px] w-full py-[2px]";

  const handleKeyDown = (e: React.KeyboardEvent) =>
    customFieldInputKeyDown(e, value, onSave, onCancel);

  if (field.type === "Checkbox") {
    return (
      <button
        className="text-left text-[14px] text-white-black"
        onClick={() => onSave(value === "true" ? "" : "true")}
      >
        {value === "true" ? "Yes" : "No"}
      </button>
    );
  }

  if (field.type === "Select" && field.options && field.options.length > 0) {
    return (
      <select
        ref={inputRef as React.MutableRefObject<HTMLSelectElement>}
        className={baseClass}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          onSave(e.target.value);
        }}
        onBlur={() => onSave(value)}
        onKeyDown={handleKeyDown}
      >
        <option value="">— clear —</option>
        {field.options.map((opt) => (
          <option key={opt.id} value={opt.label}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }

  if (field.type === "Date") {
    return (
      <input
        ref={inputRef as React.MutableRefObject<HTMLInputElement>}
        type="date"
        className={baseClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onSave(value)}
        onKeyDown={handleKeyDown}
      />
    );
  }

  if (field.type === "Number") {
    return (
      <input
        ref={inputRef as React.MutableRefObject<HTMLInputElement>}
        type="number"
        className={baseClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onSave(value)}
        onKeyDown={handleKeyDown}
        placeholder="0"
        step="any"
      />
    );
  }

  return (
    <input
      ref={inputRef as React.MutableRefObject<HTMLInputElement>}
      type="text"
      className={baseClass}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onSave(value)}
      onKeyDown={handleKeyDown}
      placeholder="Enter value…"
    />
  );
}

export default TaskInfo;
