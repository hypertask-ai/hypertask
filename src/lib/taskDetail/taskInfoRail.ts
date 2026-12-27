import type { CustomFieldType } from "@prisma/client";
import type { CSSProperties, MutableRefObject } from "react";
import type { ITask } from "@/models/model";
import type { CustomFieldValueEdits } from "./rightColumnFields";

export interface ICustomField {
  id: number;
  name: string;
  type: CustomFieldType;
  options: { id: string; label: string }[] | null;
  ranking: string;
  showInRail?: boolean | null;
}

export interface ICustomFieldValue {
  fieldId: number;
  value: string;
  numericValue: number | null;
}

export interface CustomFieldRowsProps {
  task: ITask & {
    customFieldValues?: ICustomFieldValue[];
    project?: ITask["project"] & { customFields?: ICustomField[] };
  };
  revealedFieldId: string | null;
  customEdits: CustomFieldValueEdits;
  onValueSaved: (fieldId: number | string, value: string) => void;
  onEditEnded: (fieldId: number | string, savedValue: string) => void;
}

export interface CustomFieldRowProps {
  field: ICustomField;
  existing: ICustomFieldValue | null;
  taskId: number;
  startEditing?: boolean;
  onSaved?: (fieldId: number | string, value: string) => void;
  onEditEnded?: (fieldId: number | string, savedValue: string) => void;
}

export interface CustomFieldInputProps {
  field: ICustomField;
  value: string;
  onChange: (v: string) => void;
  onSave: (v: string) => void;
  onCancel: () => void;
  inputRef: MutableRefObject<HTMLInputElement | HTMLSelectElement | null>;
}

export const cycleLabelProps = { left: 0, bottom: -40, tooltipText: "Set cycle", KeyCombination: null };

export const plainRailLabel = (title: string, tooltipText: string) => ({
  title,
  left: 0,
  bottom: -40,
  tooltipText,
  KeyCombination: [],
  showTooltip: false,
});

export const dueDateLabelProps = (mobile: boolean) => ({
  stopPropogation: true,
  flexBasis: false,
  fontWeight: 500,
  fontSize: mobile ? 12 : 13,
  isTaskInfo: true,
});

export const customFieldValueFor = (values: ReadonlyArray<ICustomFieldValue> | undefined, fieldId: number) =>
  values?.find((entry) => entry.fieldId === fieldId) ?? null;

export const desktopRailStyle = (
  placement: Pick<CSSProperties, "top" | "maxHeight">,
  reserveScrollbar: boolean,
): CSSProperties => ({
  ...placement,
  overflowY: "auto",
  scrollbarGutter: reserveScrollbar ? "stable" : undefined,
  overscrollBehavior: "contain",
});

export const sizeTitle = (size: string | undefined) => (!size || size === "-" ? "No size" : size);

export const hiddenFieldsTitle = (count: number) => `+ ${count} more field${count === 1 ? "" : "s"}`;

export const stalenessTitle = ({ inColumnDays, lastCommentDays, onBoardDays }: {
  inColumnDays: number | null;
  lastCommentDays: number | null;
  onBoardDays: number | null;
}) => {
  const lastComment = lastCommentDays === null ? "no comments yet" : `last comment ${lastCommentDays}d ago`;
  return `${inColumnDays ?? 0}d in column · ${lastComment} · ${onBoardDays ?? 0}d on board`;
};

export const relatedTaskInfo = (
  relationId: number,
  task: Pick<ITask, "title" | "ticketNumber" | "projectId" | "uniqueIndex">,
) => ({
  title: task.title ?? "",
  ticketNumber: task.ticketNumber?.toUpperCase() ?? "",
  id: relationId,
  route: `/detail/project-${task.projectId}/${task.uniqueIndex}`,
});
