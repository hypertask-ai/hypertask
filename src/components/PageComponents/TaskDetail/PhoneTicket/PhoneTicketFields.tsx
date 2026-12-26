import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ITask } from "@/models/model";
import globalConstants from "@/lib/constants";
import { EMPTY_TICKET_SUMMARY } from "@/lib/taskDetail/emptySummary";
import { TaskSummaryMobile } from "@/components/Modals/Sheets/SummarySheet";

const TOUCH = "flex h-11 min-w-11 shrink-0 items-center appearance-none border-0 bg-transparent p-0 touch-manipulation";
const CHIP = "flex h-7 max-w-[150px] items-center gap-1 rounded-sm bg-label-span px-2 text-meta font-medium text-white-black";

interface PhoneTicketFieldsProps {
  task: ITask;
  priorityIndex?: number;
  onStatus?: () => void;
  onBoard?: () => void;
  onPriority?: () => void;
  children?: ReactNode;
}

export default function PhoneTicketFields({ task, priorityIndex, onStatus, onBoard, onPriority, children }: PhoneTicketFieldsProps) {
  const [open, setOpen] = useState(false);
  const priority = globalConstants.PriorityConstants.find(({ priority_index }) => priority_index === priorityIndex);
  const summary = task.Task_Summary?.[0]?.content;
  const chips = [
    { name: "Status", text: task.section, onClick: onStatus },
    { name: "Board", text: task.project?.title, onClick: onBoard },
    { name: "Priority", text: priority?.Priority_Value, onClick: onPriority },
  ].filter(({ text }) => text);

  return (
    <div data-phone-ticket-fields className="w-full">
      <div className="flex h-11 w-full items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto scrollbar-none">
          {chips.map(({ name, text, onClick }) => (
            <button key={name} type="button" aria-label={`${name}: ${text}`} onClick={onClick} className={TOUCH}>
              <span className={CHIP}><span className="truncate">{text}</span></span>
            </button>
          ))}
          {summary && summary !== EMPTY_TICKET_SUMMARY && (
            <TaskSummaryMobile markdown={summary} triggerClassName={TOUCH} trigger={<span className={CHIP}>Summary</span>} />
          )}
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((shown) => !shown)}
          className={`${TOUCH} gap-1 text-meta font-medium text-text-light-gray`}
        >
          All details
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className={open ? "rotate-180" : undefined} />
        </button>
      </div>
      {open && children}
    </div>
  );
}
