export type AccountSwitchKeyEvent = Pick<
  KeyboardEvent,
  "altKey" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "repeat" | "target" | "preventDefault" | "stopImmediatePropagation"
>;

type ShortcutAccount = { id: number; sessionToken: string };

export const ACCOUNT_SWITCH_SHORTCUT_KEYS = ["CTRL", "SHIFT", "1-9"];

export const accountSwitchShortcutLabel = (index: number) => `Ctrl+Shift+${index + 1}`;

export const accountSwitchIndex = (event: AccountSwitchKeyEvent): number | null => {
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.repeat) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  return digit ? Number(digit) - 1 : null;
};

export const isEditableTarget = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  const tag = element?.tagName?.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || element?.isContentEditable === true ||
    Boolean(element?.closest?.('[contenteditable="true"], .ProseMirror'));
};

export const accountSwitchTarget = <A extends ShortcutAccount>(
  event: AccountSwitchKeyEvent,
  accounts: readonly A[],
  activeId: number | null,
): A | null => {
  const index = accountSwitchIndex(event);
  if (index === null || isEditableTarget(event.target)) return null;
  const target = accounts[index];
  if (!target?.sessionToken || target.id === activeId) return null;
  return target;
};

export const runAccountSwitchShortcut = <A extends ShortcutAccount>({
  event,
  enabled,
  accounts,
  activeId,
  switchAccount,
}: {
  event: AccountSwitchKeyEvent;
  enabled: boolean;
  accounts: readonly A[];
  activeId: number | null;
  switchAccount: (sessionToken: string) => Promise<boolean>;
}): Promise<boolean> | null => {
  if (!enabled) return null;
  const target = accountSwitchTarget(event, accounts, activeId);
  if (!target) return null;
  event.preventDefault();
  event.stopImmediatePropagation();
  return switchAccount(target.sessionToken);
};
