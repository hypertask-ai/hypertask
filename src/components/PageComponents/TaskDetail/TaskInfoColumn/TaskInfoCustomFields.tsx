import React, { useState } from "react";
import {
  customFieldRailRows,
  type CustomFieldValueEdits,
} from "@/lib/taskDetail/rightColumnFields";
import {
  ClickableSpan,
  LocalRightSideInfo,
  TaskInfoRow,
  TaskInfoValue,
} from "@/components/PageComponents/TaskDetail/MainPageComponents";
import {
  type ICustomField,
  type ICustomFieldValue,
  type ITaskInfoContainer,
} from "./taskInfoHelpers";
import { customFieldInputKeyDown, useCustomFieldRowState } from "./useTaskInfoLogic";

export function CustomFieldRows({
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
