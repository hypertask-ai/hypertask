import Link from "next/link";
import React from "react";

import { ITask } from "@/models/model";
import { estimatedTaskCardHeight } from "@/lib/boardStartup/taskCardHeight";
import type { DraggableProvided } from "@hello-pangea/dnd";

type ProgressiveTaskPlaceholderProps = {
  task: ITask;
  provided: DraggableProvided;
  onReveal: (taskId: number, restoreFocus?: boolean) => void;
  onOpen: (task: ITask) => void;
  keyboardAccessible?: boolean;
  minHeight?: number;
};

const ProgressiveTaskPlaceholder = ({
  task,
  provided,
  onReveal,
  onOpen,
  keyboardAccessible = false,
  minHeight,
}: ProgressiveTaskPlaceholderProps) => {
  return (
  <div
    ref={provided.innerRef}
    id={`task-${task.id}`}
    data-progressive-task-id={task.id}
    aria-label={task.title}
    className="block rounded-[5px] border-thin border-transparent bg-cardBackground py-2 pl-3 pr-2 text-dense text-white-black"
    {...provided.draggableProps}
    {...provided.dragHandleProps}
    style={{
      minHeight: minHeight ?? estimatedTaskCardHeight(task),
      ...provided.draggableProps.style,
    }}
    onFocus={(event) => {
      if (event.currentTarget.matches(":focus-visible")) {
        onReveal(task.id, true);
      }
    }}
  >
    <Link
      href={`/detail/project-${task.projectId}/${task.uniqueIndex}`}
      prefetch={false}
      tabIndex={keyboardAccessible ? 0 : -1}
      className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      onKeyDown={(event) => {
        if (!keyboardAccessible || event.key !== " ") return;
        event.preventDefault();
        onOpen(task);
      }}
      onClick={(event) => {
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        onOpen(task);
      }}
    >
      {task.title}
    </Link>
  </div>
  );
};

export default React.memo(ProgressiveTaskPlaceholder);
