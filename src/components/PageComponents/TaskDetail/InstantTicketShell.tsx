"use client";

import type { TaskId, UserId } from "@/lib/ids";
import { useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { GitMerge, GitPullRequest, TriangleAlert } from "lucide-react";
import type { ITask } from "@/models/model";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useRecoilValue } from "@/lib/state";
import { appShellRailAtom, currentUserAtom, showTaskHistoryAtom } from "@/store";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10923_THUMB_BUTTONS_FLAG } from "@/lib/flags/definitions/htpr-10923-thumb-buttons";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";
import PhoneTicketFields from "./PhoneTicket/PhoneTicketFields";
import { BELOW_PHONE_BAR_HEIGHT } from "./TaskDetailMainContainer";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import { linkedCommentHtml } from "@/lib/taskDetail/commentHtml";
import { startTicketInPlace } from "@/lib/taskDetail/holdTicketStart";
import { ticketStartFrom } from "@/lib/taskDetail/initialTicketPosition";
import { standInThread } from "@/lib/taskDetail/standInThread";
import { isCommentCreatedByUser } from "@/lib/htc/isCommentCreatedByUser";
import { summaryTeaser } from "@/utils/summaryTeaser";
import { type BrandedAssignees, splitAssignees } from "@/lib/assignees";
import { derivePullRequestDisplayState } from "@/lib/pullRequests/githubPullRequests";
import { taskDetailReadKey } from "@/lib/taskDetailReads";
import { formatWaitingOnAge } from "@/lib/waitingOn";
import globalConstants from "@/lib/constants";
import { taskDetailClasses, taskDetailSpacing } from "@/lib/configs/taskDetail.config";
import { cn } from "@/utils/undoActions/helperFuncs";
import { sanitizeAiHtml, sanitizeDescriptionHtml } from "@/utils/helperFunctions/sanitizeHtml";
import formatDateDifference from "@/utils/generateTime";
import styles from "@/styles/tiptap.module.scss";
import dragStyles from "@/styles/FileDragAndDrop.module.scss";
import { getCollapsedCommentPreview } from "./CommentAndDescription/CommentContainer/CollapsedCommentPreview";
import { buildRelationSections, deriveStaleness, estimateSizeLabel, isWaitingOnOverdue, placeBelowTitle } from "./TaskInfoColumn/taskInfoHelpers";
import { pullRequestBadgeByState } from "./pullRequestBadge";
import { toEditorHtml } from "./CommentAndDescription/DescriptionContainer/staticDescriptionHtml";

const TITLE_STYLE = {
  resize: "none",
  background: "transparent",
  width: "100%",
  outline: "none",
  overflow: "hidden",
  fieldSizing: "content",
} as CSSProperties;

type Viewer = { id: number; displayName?: string | null } | null | undefined;

const shortDate = (date: Date | string) => new Date(date).toLocaleDateString("en-US", { month: "short", day: "2-digit" });

const detailRow = (label: string, value: ReactNode, isMbl: boolean) => (
  <div key={label} className={cn("flex w-full shrink-0 items-start", isMbl ? "min-h-[24px] gap-2 text-meta" : label === "ID" ? "min-h-[27px]" : "min-h-[24px]")}>
    <span className={cn("font-medium text-text-light-gray", isMbl ? "w-[88px] shrink-0" : "w-[25%] @sm:w-1/2")}>{label}</span>
    <div className={cn("w-full min-w-0", !isMbl && "ml-[20px]")}>{value}</div>
  </div>
);

const pullRequestLines = (pullRequests: ITask["pullRequests"]) => !!pullRequests?.length && (
  <div className="flex min-w-0 flex-col gap-1 overflow-hidden">
    {pullRequests.map(({ id, number, repositoryName, lifecycle, checkState }) => {
      const state = derivePullRequestDisplayState(lifecycle, checkState);
      const { color, label } = pullRequestBadgeByState[state];
      const Icon = state === "merged" ? GitMerge : GitPullRequest;
      return (
        <span key={id} className="flex w-full min-w-0 items-center gap-1.5 overflow-hidden py-0.5">
          <Icon size={14} strokeWidth={1.8} className="shrink-0" style={{ color }} />
          <span className="min-w-0 flex-1 truncate text-white-black">#{number} {repositoryName}</span>
          <span className="inline-flex shrink-0 items-center gap-1 text-micro font-semibold leading-none" style={{ color }}>
            <span className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
            {label}
          </span>
        </span>
      );
    })}
  </div>
);

function waitingOnLine(task: ITask, loaded: ITask | undefined, viewer: Viewer, now: number) {
  if (!task.waitingOnUserId && !task.waitingOnAgentId) return null;
  const people = [task.waitingOnUser, viewer, ...(task.assignees ?? []).map(({ user }) => user)];
  const name = task.waitingOnAgentId ? loaded?.waitingOnAgent?.displayName : people.find((person) => person?.id === task.waitingOnUserId)?.displayName;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 font-medium text-white-black">
      <span className="truncate">{name ?? "\u00a0"}</span>
      {name && task.waitingOnSetAt && (
        <span className={cn("shrink-0", isWaitingOnOverdue(task.waitingOnSetAt, now) ? "text-[var(--color-task-age-hot)]" : "text-text-light-gray")}>· {formatWaitingOnAge(task.waitingOnSetAt, now)}</span>
      )}
    </span>
  );
}

const relatedTickets = (loaded: ITask) => buildRelationSections(loaded).map(({ title, items }) => (
  <div key={title} className="flex w-full shrink-0 flex-col items-start gap-2 text-text-light-gray">
    <span className="font-medium text-text-light-gray max-md:text-meta">{title}</span>
    <div className="flex w-full min-w-0 flex-col gap-1">
      {items.map(({ relation, task }) => task && (
        <span key={relation.id} className="block min-h-[20px] w-full truncate text-meta leading-5">
          <span className="text-label-component font-medium">{task.ticketNumber?.toUpperCase()}</span>
          <span className="ml-1">{task.title}</span>
        </span>
      ))}
    </div>
  </div>
));

function ticketRows(task: ITask, loaded: ITask | undefined, viewer: Viewer, now: number, isMbl: boolean): [string, ReactNode][] {
  const { humanAssignees, agentAssignees } = splitAssignees(task.assignees?.filter((row) => !row.agentId || row.agent || row.userId === viewer?.id) as BrandedAssignees | undefined);
  const pill = (text: string | undefined, dot?: string) => text && (
    <span key={text} className={cn(isMbl ? "text-meta" : "text-dense", "inline-flex min-h-[20px] w-fit max-w-full items-center gap-1 rounded-sm bg-label-span px-1.5 py-0.5 font-medium leading-none text-white-black")}>
      {dot && <span className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: dot }} />}
      <span className="truncate">{text}</span>
    </span>
  );
  const plain = (text: string | undefined) => text && (isMbl ? pill(text) : <span className="block max-w-full truncate text-text-light-gray">{text}</span>);
  const people = (users: { id: number | string; displayName?: string | null }[]) => users.length > 0 && (
    <div className={isMbl ? "flex flex-wrap gap-1" : "space-y-3 pb-[12px] font-medium text-text-light-gray"}>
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
  const tags = [...(task.taskLabels ?? [])].sort((a, b) => Number(a.id) - Number(b.id)).flatMap(({ label }) => label?.value ? [label.value] : []);
  const rows: [string, ReactNode][] = [
    ["Assignees", people(humanAssignees)],
    ["Agents", people(agentAssignees)],
    ["ID", plain(task.ticketNumber?.toUpperCase())],
    ["Status", plain(task.section)],
    ["Project", plain(task.project?.title)],
    ["Waiting on", waitingOnLine(task, loaded, viewer, now)],
    ["Due date", task.dueDate && pill(shortDate(task.dueDate))],
    ["Start date", task.startDate && pill(shortDate(task.startDate))],
    ["Time", task.project?.timeTrackingEnabled && <span className="text-text-light-gray max-md:flex max-md:min-h-11 max-md:items-center">Start&nbsp; Log time</span>],
    ["Priority", priority && pill(priority.Priority_Value, priority.priority_index === 1 || priority.priority_index === 2 ? priority.colorCode : undefined)],
    ["Task size", size !== "-" && plain(size)],
    ["Tags", tags.length > 0 && <div className="flex flex-wrap gap-2">{tags.map((tag) => pill(tag))}</div>],
  ];
  return rows.filter(([label, value]) => value || label === "Project");
}

type Thread = NonNullable<ReturnType<typeof standInThread>>;

const attachmentTiles = (files: Thread["rows"][number]["files"], isMbl: boolean) => files.length > 0 && (
  <div className={cn("flex flex-wrap gap-2", isMbl ? "mb-2 mt-3" : "pb-4 pl-4")}>
    {files.map(({ name, picture }, index) => (
      <div key={index} className={cn("rounded-md border border-comment-description-border text-center", isMbl ? "w-[60px] p-1 text-micro leading-tight" : "mb-2 p-2 text-dense")}>
        <div className={cn("mx-auto rounded-md bg-label-span", isMbl ? "mb-1 size-[52px]" : picture ? "my-1 size-[68px]" : "my-4 size-[18px]")} />
        <span className={isMbl ? "line-clamp-2 break-words px-0.5" : "line-clamp-1 h-[30px] w-[60px] py-2"}>{name}</span>
      </div>
    ))}
  </div>
);

function commentRow({ comment, files, folded, unread, firstUnread }: Thread["rows"][number], unreadCount: number, viewerId: number, isMbl: boolean) {
  const byline = (
    <span className="flex h-[21px] items-center gap-2 text-content text-text-light-gray">
      {unread && <span className="-mr-1 size-[6px] shrink-0 rounded-full bg-[var(--color-amber-500)]" />}
      <span className="size-[18px] shrink-0 rounded-full bg-label-span" />
      {comment.agent?.displayName ?? comment.agentDisplayName ?? comment.creator?.displayName}
    </span>
  );
  const when = formatDateDifference(comment.createdAt);
  const text = (
    <>
      {!folded && comment.summary?.trim() && (
        <div className="mb-2 truncate border-b border-light-black-border-1 pb-2 text-content italic text-text-light-gray">TL;DR {summaryTeaser(comment.summary)}</div>
      )}
      <div
        className={cn("text-white-black", styles.editorContainer, styles.customLineBreak, isMbl ? folded && "line-clamp-3" : cn(styles.ProseMirror, "w-full max-w-[85cqw] break-words @lg:max-w-[650px]"))}
        dangerouslySetInnerHTML={{ __html: sanitizeAiHtml(linkedCommentHtml(comment.text)) }}
      />
    </>
  );
  const divider = firstUnread && (
    <div className={cn("flex items-center gap-2 text-micro font-semibold uppercase text-[color:var(--color-amber-500)]", isMbl ? "px-1 pb-1 pt-2" : "px-3 py-1")}>
      <div className="h-px flex-1 border-t border-current opacity-45" />
      <span>{unreadCount} NEW</span>
      <div className="h-px flex-1 border-t border-current opacity-45" />
    </div>
  );
  if (isMbl) return (
    <div className="py-1">
      {divider}
      <div className={cn("flex items-center gap-1 text-meta text-text-light-gray", comment.creator?.id === viewerId && "justify-end")}>{byline}, {when}</div>
      <div className={cn("rounded-sm", styles.hellow, taskDetailClasses.commentCard, isCommentCreatedByUser(comment, viewerId as UserId) ? "bg-self-comment" : "bg-comment-description")}>
        {text}
        {attachmentTiles(files, isMbl)}
        <div className="mt-2 h-[14px]" />
      </div>
    </div>
  );
  if (folded) return (
    <div className="my-[4px] rounded border-l-4 border-transparent">
      <div className={cn("grid w-full items-center", styles.stackedContainer, styles.hellow)}>
        {byline}
        <span className="min-w-0 truncate px-[10px] text-content text-muted-foreground">{getCollapsedCommentPreview(comment.text ?? "", comment.attachments, true)}</span>
        <span className="whitespace-nowrap pl-[100px] text-content text-text-light-gray">{when}</span>
      </div>
    </div>
  );
  return (
    <>
      {divider}
      <div className={cn("my-[8px] rounded border-l-4 border-comment-description-border bg-comment-description text-white-black shadow-md", taskDetailClasses.commentCard)}>
        <div className={cn("grid w-full items-center", styles.unstackedContainer, styles.hellow)}>
          <div className="flex items-center justify-between">
            {byline}
            <span className="whitespace-nowrap text-meta text-text-light-gray">{when}</span>
          </div>
          <div className={cn("relative", styles.unstacked_grid_row2)}>{text}</div>
        </div>
        {attachmentTiles(files, isMbl)}
      </div>
    </>
  );
}

function useLoadedData<T>(queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const read = () => queryClient.getQueryData<T>(queryKey);
  return useSyncExternalStore((onChange) => queryClient.getQueryCache().subscribe(onChange), read, read);
}

export default function InstantTicketShell({ task }: { task: ITask }) {
  const isMbl = !!useContext(MobileViewContext);
  const thumbButtonsOn = useFlag(HTPR_10923_THUMB_BUTTONS_FLAG);
  const phoneTicketOn = useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG);
  const phonePage = phoneTicketOn && isMbl;
  const railShown = useRecoilValue(appShellRailAtom) && !isMbl;
  const [menu] = useState(() => globalThis.document?.querySelector(".app-shell-rail")?.outerHTML);
  const content = task.description_?.content ?? "";
  const description = useMemo(() => sanitizeDescriptionHtml(toEditorHtml(content)), [content]);
  const query = window.location.search;
  const inInbox = new URLSearchParams(query).has("inboxFlow");
  const viewer = useRecoilValue(currentUserAtom);
  const viewerId = viewer?.id;
  const loadedTicket = useLoadedData<ITask>(taskDetailReadKey(viewerId, task.id as TaskId));
  const loadedComments = useLoadedData<Parameters<typeof standInThread>[0]["loaded"]>([globalConstants.CommentsTQPrefixKey, task.id]);
  const showsHistory = useRecoilValue(showTaskHistoryAtom);
  const { scrollSetting, commentsStacked } = useGetUserPreferences().data;
  const thread = useMemo(() => {
    return loadedComments && viewerId && !showsHistory ? standInThread({ loaded: loadedComments, taskId: task.id, viewerId, foldsComments: commentsStacked, scrollSetting, searchParams: new URLSearchParams(query) }) : undefined;
  }, [loadedComments, task.id, viewerId, showsHistory, commentsStacked, scrollSetting, query]);
  const awaitsComments = !thread && !!viewerId && !showsHistory && !!task.totalComments && ticketStartFrom({
    searchParams: new URLSearchParams(query), scrollSetting, lastReadAt: task.taskReadStates?.[0]?.lastReadAt,
  }) === "bottom";
  const ticketStart = awaitsComments ? "bottom" : thread?.ticketStart;
  const startsBelowTop = !!ticketStart && ticketStart !== "top";
  useLayoutEffect(() => {
    if (startsBelowTop && !window.location.hash) startTicketInPlace(true);
  }, [startsBelowTop, task.id]);
  const inboxButtons = inInbox || !!task._count?.notifications;
  const [now] = useState(() => Date.now());
  const { inColumnDays, lastCommentDays, staleLevel } = deriveStaleness(task, now);
  const author = task.agent ?? task.user;
  const phoneInset = isMbl && taskDetailSpacing.mobile.descriptionContainer;
  const pullRequests = pullRequestLines(loadedTicket?.pullRequests);
  const details = (
    <div
      data-task-properties-rail
      style={isMbl ? undefined : placeBelowTitle(0)}
      className={cn(
        "flex w-full flex-col items-center rounded-[4px] bg-comment-description text-content shadow-md",
        isMbl ? "gap-3 px-[10px] py-2" : "sticky ml-2 h-fit min-w-[260px] max-w-[312px] gap-4 overflow-y-auto px-[16px] py-[10px] font-medium @lg:ml-[16px]",
      )}
    >
      {ticketRows(task, loadedTicket, viewer, now, isMbl).map(([label, value]) => detailRow(label, value, isMbl))}
      <span className="flex h-[18px] w-fit items-center text-meta text-text-light-gray">+ Add field</span>
      {staleLevel !== "none" && (
        <div className={cn("flex h-5 w-full shrink-0 items-center gap-1.5 text-dense font-medium", staleLevel === "hot" ? "text-[var(--color-task-age-hot)]" : "text-[var(--color-task-age-warn)]")}>
          <TriangleAlert size={12} className="shrink-0" />
          <span className="truncate">{inColumnDays ?? 0}d in column · {lastCommentDays === null ? "no comments yet" : `${lastCommentDays}d since last comment`}</span>
        </div>
      )}
      {pullRequests && detailRow("Pull requests", pullRequests, isMbl)}
      {loadedTicket && relatedTickets(loadedTicket)}
    </div>
  );
  return (
    <div className={railShown ? "md:pl-[var(--app-shell-rail-w,48px)]" : undefined}>
      {railShown && (menu ? <div inert dangerouslySetInnerHTML={{ __html: menu }} /> : <div className="fixed left-0 top-0 h-[100svh] w-[var(--app-shell-rail-w,48px)] border-r-[1.3px] border-light-black-border-1 bg-containerBackground max-md:hidden" />)}
      <div data-task-detail-path={`/detail/project-${task.projectId}/${task.uniqueIndex}`} data-instant-ticket-shell data-ticket-page data-phone-ticket-text={phonePage && thumbButtonsOn ? "" : undefined} className="contents">
        <div className={cn("@container flex w-full min-w-0 flex-col items-center bg-taskDetailPage", phonePage ? BELOW_PHONE_BAR_HEIGHT : "min-h-screen")}>
          <div className={isMbl
            ? cn("flex w-full flex-col bg-taskDetal-container", phonePage ? BELOW_PHONE_BAR_HEIGHT : "min-h-screen")
            : "mx-auto flex min-h-screen w-full min-w-0 max-w-[71rem] flex-col items-start space-y-4 bg-taskDetal-container"}>
            <div data-title-container="stand-in" className={cn("w-full bg-inherit text-white-black", !phonePage && "sticky z-sticky", phonePage ? cn("leading-5", taskDetailClasses.titleGutter, thumbButtonsOn && taskDetailClasses.titleBesideBack) : isMbl
              ? cn("top-[env(safe-area-inset-top)] border-b border-border-light-gray-thin pt-2", taskDetailClasses.titleGutter)
              : "top-0 pb-[8px] pt-9 @xs:pl-[5.125rem] @xs:pr-[18px] @sm:pr-16", startsBelowTop && !isMbl && "shadow-[0_1px_0_0_var(--border-light-gray-thin)]")}>
              <div className={cn("flex w-full items-center gap-2", !phonePage && "xs:pb-2")}>
                <textarea
                  id="title-input"
                  data-testid="task-detail-title"
                  rows={1}
                  readOnly
                  value={task.title ?? ""}
                  className="font-bold"
                  style={{ ...TITLE_STYLE, fontSize: isMbl ? "var(--ticket-title-size, 16px)" : 24, minHeight: 37 }}
                />
                {!phonePage && <div className={cn("shrink-0", isMbl ? "h-8 w-[72px]" : inInbox ? "h-[26px] w-[295px]" : "h-[26px] w-[262px]")} />}
              </div>
              {!phonePage && task.Task_Summary?.length !== 0 && <div className={isMbl ? "border-y border-light-black-border-1 py-2 text-content" : "text-dense"}>&nbsp;</div>}
            </div>
            <div className={isMbl ? "flex w-full flex-col px-[10px] pb-[50px] pt-2" : cn("mt-0 flex w-full flex-1 pl-1", taskDetailClasses.gutter)}>
              {phoneTicketOn && isMbl ? <PhoneTicketFields task={task} priorityIndex={task.priority?.priority_index} /> : isMbl && details}
              <div className={isMbl ? "w-full" : "flex min-w-[500px] max-w-[680px] flex-1 flex-col pb-[40px]"}>
                <div data-ticket-start={ticketStart}>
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
                {thread?.rows.map((row) => (
                  <div key={row.comment.id} data-ticket-first-unread={row.firstUnread || undefined} className="flow-root">{commentRow(row, thread.unreadCount, viewerId!, isMbl)}</div>
                ))}
                {awaitsComments && <div data-ticket-comments-loading className="my-2 min-h-[100svh] w-full rounded bg-comment-description shadow-md" />}
                </div>
                {(thread || awaitsComments) && !isMbl && (
                  <>
                    <div className="my-[8px] w-full rounded-md border-l-4 border-transparent bg-comment-description px-[16px] pb-1 pt-[20px] shadow-md">
                      <p className="min-h-[117px] text-content text-[color:var(--color-comment-hint)]">Tip: Hit CTRL+M to comment</p>
                    </div>
                    <div className="shrink-0 @sm:h-6 @lg:h-16 @xl:h-48" />
                  </>
                )}
              </div>
              {!isMbl && details}
            </div>
            {isMbl && (
              <>
                <div className={cn("shrink-0", thumbButtonsOn ? "h-[122px]" : inboxButtons ? "h-[106px]" : "h-[74px]")} />
                <div className="fixed bottom-0 left-0 z-floating w-full rounded-[4px] bg-cardBackground px-[12px] pb-[calc(6px+env(safe-area-inset-bottom))] shadow-md">
                  <div className="flex h-4 items-center justify-center"><span className="h-1 w-9 rounded-full bg-text-light-gray" /></div>
                  {!thumbButtonsOn && inboxButtons && <div className="h-8" />}
                  <div className="flex h-[52px] items-center rounded-[4px] bg-newcomment-well px-[12px] text-content text-[color:var(--color-comment-hint)]">Add a comment…</div>
                  {thumbButtonsOn && <div className="h-12" />}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
