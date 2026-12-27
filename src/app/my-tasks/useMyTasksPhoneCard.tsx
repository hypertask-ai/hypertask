import { AgendaRow } from "@/components/PageComponents/Calendar/MobileCalendar";
import type { TableViewProps } from "@/components/PageComponents/Kanban/TableView/tableViewShared";
import { useGetUserDrafts } from "@/hooks/General/useGetUserDrafts";
import type { CardPart } from "@/lib/kanban/cardParts";

export function useMyTasksPhoneCard(
  phoneCards: boolean,
  userId: number,
  cardParts?: readonly CardPart[],
): TableViewProps["renderCard"] {
  const { draftTaskIds } = useGetUserDrafts(phoneCards ? userId : undefined);
  if (!phoneCards) return undefined;
  return function renderPhoneCard(task, onOpen) {
    return <AgendaRow
      task={task}
      project={task.project}
      hasDraft={draftTaskIds.has(task.id)}
      onOpen={onOpen}
      sentCardParts={cardParts}
    />;
  };
}
