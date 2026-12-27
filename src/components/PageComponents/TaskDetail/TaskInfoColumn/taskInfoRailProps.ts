type ShortcutKeys = readonly (string | null)[];

const BELOW_ROW = { left: 0, bottom: -40 };

const modifierKey = (isApple: boolean) => (isApple ? "CMD" : "CTRL");

const railLabel = (title: string, tooltipText: string, KeyCombination: ShortcutKeys | null) => ({
  ...BELOW_ROW,
  title,
  tooltipText,
  KeyCombination,
});

const railTooltip = (text: string, keyCombination: ShortcutKeys) => ({
  ...BELOW_ROW,
  text,
  keyCombination,
});

export const railLabels = {
  id: (isApple: boolean) => railLabel("ID", "Copy task ID", [modifierKey(isApple), "SHIFT", "I"]),
  status: railLabel("Status", "Change Status", ["M"]),
  project: railLabel("Project", "Change Project", ["SHIFT", "M"]),
  waitingOn: railLabel("Waiting on", "Change blocked by person", ["B"]),
  dueDate: railLabel("Due date", "Set due date", ["D"]),
  startDate: railLabel("Start date", "Set start date", null),
  repeats: railLabel("Repeats", "Change repeat", null),
  priority: railLabel("Priority", "Set priority", ["P"]),
  size: railLabel("Task size", "Set task size", ["S"]),
  tags: railLabel("Tags", "Set tags", ["T"]),
};

export const railTooltips = {
  copyTitleAndId: (isApple: boolean) => railTooltip("Copy task title & ID", [modifierKey(isApple), "I"]),
  copyId: (isApple: boolean) => ({
    ...railTooltip("Copy task ID", [modifierKey(isApple), "SHIFT", "I"]),
    bottom: -75,
  }),
  status: railTooltip("Change Status", ["M"]),
  moveToSection: (sectionTitle: string) => railTooltip(`Move task to ${sectionTitle}`, ["SHIFT", "L, →"]),
  project: railTooltip("Change Project", ["SHIFT", "M"]),
  goToProject: railTooltip("Go to Project", ["G", null, "B"]),
  dueDate: railTooltip("Set due date", ["D"]),
  priority: railTooltip("Set priority", ["P"]),
  size: railTooltip("Set task size", ["S"]),
  tags: railTooltip("Set tags", ["T"]),
};
