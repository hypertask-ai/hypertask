const editorAriaLabels: Partial<Record<string, string>> = {
  snippet: "Snippet content",
  "create-comment": "Comment",
  "read-edit-comments": "Edit comment",
  "read-edit-description": "Description",
};

export const editorAttributesForMode = (
  mode: string,
  ariaLabel?: string,
  baseAttributes: Record<string, string> = {},
) => {
  const label = ariaLabel ?? editorAriaLabels[mode];
  if (!label) return baseAttributes;
  return {
    ...baseAttributes,
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": label,
  };
};
