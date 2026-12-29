"use client";

import type { TaskId } from "@/lib/ids";
import { ExternalLink, Lightbulb } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";

import RelativeTime from "@/components/Common/RelativeTime";
import { notifyError } from "@/lib/errors/userError";
import CommentBodyDesktop from "./CommentContainer/CommentBodyDesktop";
import styles from "@/styles/tiptap.module.scss";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import type { SerializedAgentRunActivity } from "@/lib/agentRuns/model";
import { safeAgentRunActivityLink } from "@/lib/agentRuns/taskActivityFeed";
import { refreshTaskComments } from "@/lib/realtime/taskCommentsRefresh";
import { cn } from "@/utils/undoActions/helperFuncs";

const AgentRunActivityRow = ({
  activity,
  taskId,
}: {
  activity: SerializedAgentRunActivity;
  taskId: TaskId;
}) => {
  const queryClient = useQueryClient();
  const [pendingValue, setPendingValue] = useState<string | null>(null);
  const selectionLocked = activity.selectedOption !== null || pendingValue !== null;
  const { agentLaneFold } = useTaskContext();
  const laneCollapsed = agentLaneFold.taskId === taskId && agentLaneFold.collapsed;
  const rowRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const focusWasInside = useRef(false);
  const captureFocus = useCallback((node: HTMLDivElement | null) => {
    if (node) return;
    focusWasInside.current ||= rowRef.current?.contains(document.activeElement) ?? false;
  }, []);
  const captureHeader = useCallback((node: HTMLDivElement | null) => {
    headerRef.current = node;
    captureFocus(node);
  }, [captureFocus]);
  const [override, setOverride] = useState<{ version: number; taskId: number; collapsed: boolean } | null>(null);

  const selectOption = async (value: string) => {
    if (selectionLocked) return;
    setPendingValue(value);
    try {
      const response = await fetch(
        `/api/mcp/agents/runs/${encodeURIComponent(activity.runId)}/activities/${encodeURIComponent(activity.id)}/select`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value }),
        },
      );
      const payload = await response.json().catch((parseError: unknown) => {
        console.warn("[agent-run] option response was not JSON", parseError instanceof Error ? parseError.message : String(parseError));
        return null;
      });
      if (!response.ok) {
        if (response.status === 409) {
          await refreshTaskComments(queryClient, taskId);
        }
        throw Object.assign(
          new Error(payload?.error || "Unable to select this option"),
          { status: response.status, response: { status: response.status, data: payload } },
        );
      }
      await refreshTaskComments(queryClient, taskId);
    } catch (error) {
      notifyError(error, {
        action: "select-agent-run-option",
        fallback: "Unable to select this option",
      });
    } finally {
      setPendingValue(null);
    }
  };

  const collapsed = override?.version === agentLaneFold.version && override.taskId === taskId ? override.collapsed : laneCollapsed;
  useLayoutEffect(() => {
    if (collapsed && focusWasInside.current) rowRef.current?.focus();
    if (!collapsed && activity.type === "elicitation" && rowRef.current === document.activeElement) headerRef.current?.focus();
    focusWasInside.current = false;
  }, [collapsed]);

  const type = activity.type;
  if (type === "response") return null;
  const laneAuthor = activity.agentName ? (
    <span className="shrink-0">{activity.agentName}</span>
  ) : null;
  const icon = <Lightbulb className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden />;
  const link = safeAgentRunActivityLink(activity.link);
  const linkIcon = (
    <ExternalLink
      className="mt-0.5 h-3 w-3 shrink-0 opacity-0 group-hover/link:opacity-100 focus-visible:opacity-100"
      strokeWidth={1.75}
      aria-hidden
    />
  );
  const toggleRow = () => {
    setOverride({ version: agentLaneFold.version, taskId, collapsed: !collapsed });
  };
  const rowKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggleRow();
  };

  const time = (
    <time
      dateTime={activity.createdAt}
      className="ml-auto shrink-0 text-micro"
      title={new Date(activity.createdAt).toLocaleString()}
    >
      <RelativeTime date={activity.createdAt} />
    </time>
  );

  if (!collapsed) {
    const openRowProps = {
      role: "button" as const,
      tabIndex: 0,
      "aria-label": `Agent ${activity.type}`,
      "aria-expanded": true,
      onClick: toggleRow,
      onKeyDown: rowKeyDown,
    };

    return (
      <div
        ref={rowRef}
        className="my-[8px] cursor-pointer rounded-[4px] border-l-4 border-transparent outline-none focus-visible:bg-hover-active"
        {...(activity.type === "elicitation"
          ? { role: "group" as const, "aria-label": `Agent ${activity.type}`, onClick: toggleRow }
          : openRowProps)}
      >
        <CommentBodyDesktop isStacked={false}>
          <div
            ref={captureHeader}
            className={cn(
              "flex items-center gap-2 text-meta text-text-light-gray",
              styles.unstacked_grid_row1,
              activity.type === "elicitation" && "outline-none focus-visible:bg-hover-active",
            )}
            {...(activity.type === "elicitation" ? {
              ...openRowProps,
              onClick: (event: React.MouseEvent<HTMLDivElement>) => {
                event.stopPropagation();
                toggleRow();
              },
            } : {})}
          >
            {icon}
            <span>Agent</span>
            {laneAuthor}
            {time}
          </div>
          <div
            ref={captureFocus}
            className={cn(
              "min-w-0 whitespace-pre-wrap break-words text-text-light-gray",
              styles.unstacked_grid_row2,
            )}
          >
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
                className="group/link inline-flex items-start gap-1 hover:text-white-black"
              >
                <span>{activity.text}</span>
                {linkIcon}
              </a>
            ) : activity.text}
            {activity.type === "elicitation" && activity.options ? (
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Choose a response">
                {activity.options.map((option) => {
                  const selected = activity.selectedOption?.value === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      aria-disabled={selectionLocked}
                      aria-busy={pendingValue === option.value || undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        void selectOption(option.value);
                      }}
                      className={cn(
                        "min-h-11 min-w-11 rounded-[4px] px-3 py-2 text-dense font-medium transition-colors focus-visible:outline-none focus-visible:bg-hover-active focus-visible:text-white-black",
                        selected
                          ? "bg-white-black text-white-black-inverted"
                          : "bg-hoverCardBackground text-white-black hover:bg-hover-active",
                        selectionLocked && !selected && "opacity-50",
                        pendingValue === option.value && "cursor-wait",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </CommentBodyDesktop>
      </div>
    );
  }

  return (
    <div
      ref={rowRef}
      role="button"
      tabIndex={0}
      aria-expanded={false}
      aria-label={`Agent ${activity.type}, collapsed`}
      onClick={toggleRow}
      onKeyDown={rowKeyDown}
      className="my-[4px] flex h-[29px] min-w-0 cursor-pointer items-center gap-2 rounded-[4px] border-l-4 border-transparent px-4 text-content text-text-light-gray outline-none hover:bg-active-elementBg focus-visible:bg-hover-active focus-visible:text-white-black"
    >
      {icon}
      {laneAuthor}
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
        {activity.text}
      </span>
      {time}
    </div>
  );
};

export default AgentRunActivityRow;
