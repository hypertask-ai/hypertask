"use client";

import { useContext, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import type { ITask } from "@/models/model";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useRecoilValue } from "@/lib/state";
import { appShellRailAtom } from "@/store";
import { splitAssignees } from "@/lib/assignees";
import globalConstants from "@/lib/constants";
import { taskDetailClasses, taskDetailSpacing } from "@/lib/configs/taskDetail.config";
import { cn } from "@/utils/undoActions/helperFuncs";
import { sanitizeDescriptionHtml } from "@/utils/helperFunctions/sanitizeHtml";
import formatDateDifference from "@/utils/generateTime";
import styles from "@/styles/tiptap.module.scss";
import dragStyles from "@/styles/FileDragAndDrop.module.scss";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";
import PhoneTicketFields from "./PhoneTicket/PhoneTicketFields";
import { deriveStaleness, estimateSizeLabel } from "./TaskInfoColumn/taskInfoHelpers";
import { toEditorHtml } from "./CommentAndDescription/DescriptionContainer/staticDescriptionHtml";

const TITLE_STYLE = {
  resize: "none",
  background: "transparent",
  width: "100%",
  outline: "none",
  overflow: "hidden",
  fieldSizing: "content",
} as CSSProperties;

const shortDate = (date: Date | string) => new Date(date).toLocaleDateString("en-US", { month: "short", day: "2-digit" });

function ticketRows(task: ITask, isMbl: boolean): [string, ReactNode][] {
  const { humanAssignees, agentAssignees } = splitAssignees(task.assignees);
  const pill = (text: string | undefined, dot?: string) => text && (
    <span key={text} className="inline-flex min-h-[20px] w-fit max-w-full items-center gap-1 rounded-sm bg-label-span px-1.5 py-0.5 text-dense font-medium leading-none text-white-black">
      {dot && <span className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: dot }} />}
      <span className="truncate">{text}</span>
    </span>
  );
  const plain = (text: string | undefined) => text && (isMbl ? pill(text) : <span className="block max-w-full truncate text-text-light-gray">{text}</span>);
  const people = (users: { id: number | string; displayName?: string | null }[]) => users.length > 0 && (
    <div className={isMbl ? "flex flex-wrap gap-1" : "space-y-3 pb-[12px] font-medium"}>
      {users.map((user) => isMbl ? pill(user.displayName ?? "") : (
        <div key={user.id} className="flex min-h-[21px] items-center gap-2">
          <span className="size-4 shrink-0 rounded-full bg-label-span" />
          <span className="truncate">{user.displayName}</span>
        </div>
      ))}
    </div>
  );
  const size = estimateSizeLabel(task.estimate);
  const priority = globalConstants.PriorityConstants.find(({ priority_index }) => priority_index === task.priority?.priority_index);
  const tags = (task.taskLabels ?? []).flatMap(({ label }) => label?.value ? [label.value] : []);
  const rows: [string, ReactNode][] = [
    ["Assignees", people(humanAssignees)],
    ["Agents", people(agentAssignees)],
    ["ID", plain(task.ticketNumber?.toUpperCase())],
    ["Status", plain(task.section)],
    ["Project", plain(task.project?.title)],
    ["Waiting on", (task.waitingOnUserId || task.waitingOnAgentId) && plain("\u00a0")],
    ["Due date", task.dueDate && pill(shortDate(task.dueDate))],
    ["Start date", task.startDate && pill(shortDate(task.startDate))],
    ["Time", task.project?.timeTrackingEnabled && <span className="text-text-light-gray max-md:flex max-md:min-h-11 max-md:items-center">Start&nbsp; Log time</span>],
    ["Priority", priority && pill(priority.Priority_Value, priority.priority_index === 1 || priority.priority_index === 2 ? priority.colorCode : undefined)],
    ["Task size", size !== "-" && plain(size)],
    ["Tags", tags.length > 0 && <div className="flex flex-wrap gap-2">{tags.map((tag) => pill(tag))}</div>],
  ];
  return rows.filter(([label, value]) => value || label === "Project");
}

export default function InstantTicketShell({ task }: { task: ITask }) {
  const isMbl = !!useContext(MobileViewContext);
  const phoneTicketPageOn = useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG);
  const phoneTicketPage = phoneTicketPageOn && isMbl;
  const railShown = useRecoilValue(appShellRailAtom) && !isMbl;
  const content = task.description_?.content ?? "";
  const description = useMemo(() => sanitizeDescriptionHtml(toEditorHtml(content)), [content]);
  const inInbox = !!useSearchParams()?.get("inboxFlow");
  const [now] = useState(() => Date.now());
  const { inColumnDays, lastCommentDays, staleLevel } = deriveStaleness(task, now);
  const author = task.agent ?? task.user;
  const phoneInset = isMbl && taskDetailSpacing.mobile.descriptionContainer;
  const details = (
    <div
      data-task-properties-rail
      className={cn(
        "flex w-full flex-col items-center rounded-[4px] bg-comment-description text-content shadow-md",
        isMbl ? "gap-3 px-[10px] py-2" : "ml-2 h-fit min-w-[260px] max-w-[312px] gap-4 px-[16px] py-[10px] font-medium @lg:ml-[16px]",
      )}
    >
      {ticketRows(task, isMbl).map(([label, value]) => (
        <div key={label} className={cn("flex w-full shrink-0 items-start", isMbl ? "min-h-[24px] gap-2 text-meta" : label === "ID" ? "min-h-[27px]" : "min-h-[24px]")}>
          <span className={cn("font-medium text-text-light-gray", isMbl ? "w-[88px] shrink-0" : "w-[25%] @sm:w-1/2")}>{label}</span>
          <div className={cn("w-full min-w-0", !isMbl && "ml-[20px]")}>{value}</div>
        </div>
      ))}
      <span className="flex h-[18px] w-fit items-center text-meta text-text-light-gray">+ Add field</span>
      {staleLevel !== "none" && (
        <div className={cn("h-5 w-full shrink-0 truncate text-dense font-medium", staleLevel === "hot" ? "text-[var(--color-task-age-hot)]" : "text-[var(--color-task-age-warn)]")}>
          {inColumnDays ?? 0}d in column · {lastCommentDays === null ? "no comments yet" : `${lastCommentDays}d since last comment`}
        </div>
      )}
    </div>
  );
  return (
    <div className={railShown ? "md:pl-[var(--app-shell-rail-w,48px)]" : undefined}>
      {railShown && <div className="fixed left-0 top-0 h-[100svh] w-[var(--app-shell-rail-w,48px)] border-r-[1.3px] border-light-black-border-1 bg-containerBackground max-md:hidden" />}
      <div data-task-detail-path={`/detail/project-${task.projectId}/${task.uniqueIndex}`} data-instant-ticket-shell className="contents">
        <div className="@container flex min-h-screen w-full min-w-0 flex-col items-center bg-taskDetailPage">
          <div className={isMbl
            ? "flex min-h-screen w-full flex-col bg-taskDetal-container"
            : "mx-auto flex min-h-screen w-full min-w-0 max-w-[71rem] flex-col items-start space-y-4 bg-taskDetal-container"}>
            <div className={isMbl
              ? cn("w-full text-white-black", phoneTicketPage ? "leading-5" : "border-b border-border-light-gray-thin pt-2", taskDetailClasses.titleGutter)
              : "w-full pb-[8px] pt-9 text-white-black @xs:pl-[5.125rem] @xs:pr-[18px] @sm:pr-16"}>
              <div className={cn("flex w-full items-center gap-2", !phoneTicketPage && "xs:pb-2")}>
                <textarea
                  id="title-input"
                  data-testid="task-detail-title"
                  rows={1}
                  readOnly
                  value={task.title ?? ""}
                  className="font-bold"
                  style={{ ...TITLE_STYLE, fontSize: isMbl ? 16 : 24, minHeight: isMbl ? undefined : 37 }}
                />
                {!phoneTicketPage && <div className={cn("shrink-0", isMbl ? "h-8 w-[72px]" : inInbox ? "h-[26px] w-[295px]" : "h-[26px] w-[262px]")} />}
              </div>
              {!phoneTicketPage && task.Task_Summary?.length !== 0 && <div className={isMbl ? "border-y border-light-black-border-1 py-2 text-content" : "text-dense"}>&nbsp;</div>}
            </div>
            <div className={isMbl ? "flex w-full flex-col px-[10px] py-2" : cn("mt-0 flex w-full flex-1 pl-1", taskDetailClasses.gutter)}>
              {phoneTicketPage ? <PhoneTicketFields task={task} priorityIndex={task.priority?.priority_index} /> : isMbl && details}
              <div className={isMbl ? "w-full" : "min-w-[500px] max-w-[680px] flex-1"}>
                <div className={cn(taskDetailClasses.descriptionCard, "w-full rounded-[4px] bg-comment-description text-emphasis shadow-md", isMbl ? "my-3 py-2" : "border-l-4 border-l-transparent px-[16px] pb-1 pt-[20px]")}>
                  <div className={cn("flex items-center justify-between text-content text-text-light-gray", phoneInset)}>
                    <span className="flex h-[21px] items-center gap-2">
                      <span className="size-[18px] rounded-full bg-label-span" />
                      {author?.displayName}
                    </span>
                    <span className="text-meta">{formatDateDifference(task.createdAt ?? null)}</span>
                  </div>
                  <div className={cn("text-white-black", phoneInset)}>
                    <div className={cn("w-full", taskDetailClasses.editorFrame, styles.hellow, "px-0", isMbl && "mt-2 py-1")}>
                      <div className={isMbl ? undefined : dragStyles.container}>
                        <div className={cn("mt-2 w-full max-w-[85cqw] break-normal @sm:max-w-[560px] @md:max-w-full", styles.editorContainer, styles.readOnlyDescription)}>
                          <div className={taskDetailClasses.editorText} style={{ whiteSpace: "normal", overflowWrap: "break-word" }} dangerouslySetInnerHTML={{ __html: description }} />
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="min-h-[96px]" />
                </div>
              </div>
              {!isMbl && details}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
