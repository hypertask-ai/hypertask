"use client";
/* eslint-disable tailwindcss/no-custom-classname -- these are the task detail page's own app-defined class names */

import { startTransition, useContext, useEffect, useState, type CSSProperties } from "react";
import { ArrowLeft } from "lucide-react";
import type { ITask } from "@/models/model";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { StaticDescriptionBody } from "./CommentAndDescription/DescriptionContainer/StaticDescriptionShell";

const TITLE_STYLE = {
  resize: "none",
  background: "transparent",
  width: "100%",
  outline: "none",
  overflow: "hidden",
  fieldSizing: "content",
} as CSSProperties;

export function useTicketHydrated(key: string | null, load: () => Promise<unknown>) {
  const [hydrated, setHydrated] = useState<string | null>(null);
  if (hydrated !== null && hydrated !== key) setHydrated(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      void load().then(() => {
        if (!cancelled) startTransition(() => setHydrated(key));
      }, () => {});
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [key, load]);
  return key !== null && hydrated === key;
}

function ticketFacts(task: ITask) {
  return [
    task.section,
    task.priority?.Priority_Value,
    task.dueDate ? new Date(task.dueDate).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null,
    ...(task.assignees ?? []).map((assignee) => assignee.user?.displayName),
    ...(task.taskLabels ?? []).map((taskLabel) => taskLabel.label?.value),
  ].filter((fact): fact is string => typeof fact === "string" && fact.trim() !== "");
}

export default function InstantTicketShell({ task }: { task: ITask }) {
  const isMbl = useContext(MobileViewContext);
  const facts = ticketFacts(task);
  const pills = facts.map((fact, index) => (
    <span key={`${index}:${fact}`} className="max-w-full truncate rounded-[4px] border border-border-light-gray-thin px-2 py-0.5 text-meta text-text-light-gray">
      {fact}
    </span>
  ));
  return (
    <div data-task-detail-path={`/detail/project-${task.projectId}/${task.uniqueIndex}`} data-instant-ticket-shell className="contents">
      <div className="@container flex min-h-screen w-full min-w-0 flex-col items-center bg-taskDetailPage">
        <div className={isMbl
          ? "flex min-h-screen w-full flex-col bg-taskDetal-container"
          : "mx-auto flex min-h-screen w-full min-w-0 max-w-[71rem] flex-col items-start space-y-4 bg-taskDetal-container"}>
          <div className={isMbl
            ? "flex w-full items-center gap-2 border-b border-border-light-gray-thin px-4 pb-3 pt-2 text-white-black"
            : "task-detail-horizontal-title-container flex w-full items-center gap-2 pb-3 pt-9 text-white-black"}>
            <textarea
              id="title-input"
              data-testid="task-detail-title"
              rows={1}
              readOnly
              value={task.title ?? ""}
              className="font-bold"
              style={{ ...TITLE_STYLE, fontSize: isMbl ? 16 : 24 }}
            />
            {task.ticketNumber && (
              <span data-task-ticket-id className="shrink-0 whitespace-nowrap text-meta text-text-light-gray">
                {task.ticketNumber.toUpperCase()}
              </span>
            )}
          </div>
          <div className={isMbl ? "flex w-full flex-col gap-3 px-4" : "task-detail-horizontal-padding mt-0 flex w-full flex-1 gap-6 pl-1"}>
            {isMbl && pills.length > 0 && <div className="flex flex-wrap gap-2">{pills}</div>}
            <div className="min-w-0 flex-1">
              <StaticDescriptionBody html={task.description_?.content ?? ""} isMbl={!!isMbl} />
            </div>
            {!isMbl && <div className="flex w-[260px] shrink-0 flex-col items-start gap-2 pt-2">{pills}</div>}
          </div>
        </div>
      </div>
      {!isMbl && (
        <button
          type="button"
          aria-label="Back"
          onClick={() => window.history.back()}
          className="fixed left-3 top-10 z-sticky flex size-10 items-center justify-center text-text-light-gray hover:text-white-black xl:left-10"
        >
          <ArrowLeft size={18} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}
