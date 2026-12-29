import { HintKey, ModalContainerCustom, ModalInput, ModalListContainer, ModalRowElementContainer } from "@/components/Common/CommonModalComponents";
import { SettingsScopeTabs } from "@/components/Modals/Settings/SettingsScopeTabs";
import { useSettingsNavigation } from "@/components/Modals/Settings/settingsNavigation";
import { useSetRecoilState } from "@/lib/state";
import { CommandMode } from "@/models/enums";
import { showCommandsAtom } from "@/store";
import { Search } from "lucide-react";
import { ModalBody } from "reactstrap";
import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from "react";
import UserAvatar from "@/components/Common/UserAvatar";
import {
  listAccounts,
  getActiveAccountId,
  mergeCurrentAccount,
  addAccount,
  SwitchAccount,
} from "@/lib/auth/accounts";
import { useRememberedAccountSwitch } from "@/lib/auth/accountLastRoute";
import { authClient } from "@/lib/auth/betterAuthClient";
import { forgetTicketAccountSwitch, openSwitchedTicketAccount, rememberSwitchedAccount, ticketAccountSwitchStays } from "@/lib/auth/ticketDetailLocator";
import type { UserId } from "@/lib/ids";
import { accountSwitchIndex, rememberSwitchConfirmation } from "@/lib/keyboard/accountSwitchShortcut";

interface ISwitchAccountModal {
  closeHandler: () => void;
}

type SwitchAccountRow = {
  key: string;
  label: string;
  account?: SwitchAccount;
  shortcut: string[];
  select: (byKeyboard: boolean) => void;
};

const SwitchAccountModal: React.FC<ISwitchAccountModal> = ({ closeHandler }) => {
  const [accounts, setAccounts] = useState<SwitchAccount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [switchingToken, setSwitchingToken] = useState<string | null>(null);
  const activeId = getActiveAccountId();
  const switchToAccount = useRememberedAccountSwitch();
  const setShowCommands = useSetRecoilState(showCommandsAtom);
  const { openSettings } = useSettingsNavigation();
  const [keyword, setKeyword] = useState("");
  const [movedIndex, setMovedIndex] = useState<number | null>(null);
  const shellBodyRef = useRef<HTMLDivElement | null>(null);

  const refreshAccounts = useCallback(async () => {
    const list = await listAccounts();
    setAccounts(list);
    setLoading(false);
    return list;
  }, []);

  useEffect(() => {
    let alive = true;
    listAccounts().then((list) => {
      if (!alive) return;
      setAccounts(list);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const items = useMemo<SwitchAccount[]>(
    () => mergeCurrentAccount(accounts),
    [accounts],
  );

  const switchingRef = useRef(false);
  const dismiss = useCallback(() => {
    if (!switchingRef.current) forgetTicketAccountSwitch();
    closeHandler();
  }, [closeHandler]);

  const handleSwitch = useCallback(
    async (account: SwitchAccount, byKeyboard = false) => {
      if (switchingRef.current) return;
      if (account.id === activeId || !account.sessionToken) {
        dismiss();
        return;
      }

      setError(null);
      setSwitchingToken(account.sessionToken);
      switchingRef.current = true;
      const stay = ticketAccountSwitchStays();
      let switched = false;
      if (stay) {
        try {
          const response = await authClient.multiSession.setActive({ sessionToken: account.sessionToken });
          switched = !response?.error;
        } catch {
          switched = false;
        }
        if (!switched) forgetTicketAccountSwitch();
      } else {
        switched = await switchToAccount(account);
      }
      if (switched) {
        if (byKeyboard) rememberSwitchConfirmation(account);
        rememberSwitchedAccount(account.name ?? account.email ?? "Account", account.id as UserId);
        if (stay) openSwitchedTicketAccount();
        return;
      }
      switchingRef.current = false;

      setError(
        "Couldn’t switch accounts. That session may have expired. The account list has been refreshed.",
      );
      await refreshAccounts();
      setSwitchingToken(null);
    },
    [activeId, dismiss, refreshAccounts, switchToAccount],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;

      const targetElement = e.target as HTMLElement | null;
      const targetTag = targetElement?.tagName?.toLowerCase();
      if (
        targetTag === "input" ||
        targetTag === "textarea" ||
        targetElement?.isContentEditable ||
        targetElement?.closest('[contenteditable="true"]')
      ) {
        return;
      }

      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > 9) return;
      const target = items[n - 1];
      if (!target) return;
      e.preventDefault();
      void handleSwitch(target, true);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [handleSwitch, items]);

  const rows: SwitchAccountRow[] = [
    ...items.map((account, index) => ({
      key: `account-${account.id}`,
      label: account.name ?? account.email ?? "Account",
      account,
      shortcut: index < 9 ? ["CTRL", "SHIFT", String(index + 1)] : [],
      select: (byKeyboard: boolean) => void handleSwitch(account, byKeyboard),
    })),
    { key: "add-account", label: "Add account", shortcut: [], select: () => addAccount() },
    { key: "settings", label: "Settings", shortcut: ["\\"], select: () => { dismiss(); void openSettings(); } },
  ];
  const query = keyword.trim().toLowerCase();
  const visibleRows = rows.filter(({ label, account }) =>
    `${label} ${account?.email ?? ""}`.toLowerCase().includes(query),
  );
  const activeIndex = query ? 0 : visibleRows.findIndex(({ account }) => account && account.id === activeId);
  const selectedIndex = movedIndex ?? Math.max(activeIndex, 0);

  const handleShellKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") { dismiss(); return; }
    if (target && target !== document.body && target !== document.documentElement && shellBodyRef.current && !shellBodyRef.current.contains(target)) return;
    const shortcutIndex = accountSwitchIndex(event);
    const onTab = (event.target as HTMLElement | null)?.closest?.('[role="tab"]');
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (shortcutIndex !== null) {
      if (items[shortcutIndex]) void handleSwitch(items[shortcutIndex], true);
    } else if (event.key === "Escape") {
      dismiss();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = selectedIndex + (event.key === "ArrowDown" ? 1 : -1);
      if (visibleRows[next]) {
        setMovedIndex(next);
        document.getElementById(`switch-account-row-${next}`)?.scrollIntoView({ block: "nearest" });
      }
    } else if (event.key === "Enter" && !event.isComposing && !onTab) {
      visibleRows[selectedIndex]?.select(true);
    } else if (event.key === "\\" && plain) {
      rows[rows.length - 1].select(true);
    } else {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  useEffect(() => {
    document.addEventListener("keydown", handleShellKey, true);
    return () => document.removeEventListener("keydown", handleShellKey, true);
  });

  return (
      <ModalContainerCustom
        id="switch-account-modal" isOpen={true} toggle={dismiss}
        keyboard={false} shouldCloseOnClickOutside={true} backdrop="static"
        className="max-sm:mt-[calc(max(env(safe-area-inset-top),28px)+0.5rem)] sm:min-w-[560px] sm:top-[24%] sm:max-h-fit"
      >
        <ModalBody className="p-0 rounded-[4px]">
          <div ref={shellBodyRef}>
          <div className="flex w-full p-2">
            <SettingsScopeTabs
              tabs={[{ id: "accounts", label: "Switch account" }, { id: "search", label: "Search" }]}
              activeId="accounts"
              onSelect={(tab) => {
                if (tab !== "search") return;
                dismiss();
                setShowCommands({ show: true, mode: CommandMode.Command, paletteTab: "search" });
              }}
              ariaLabel="Switch account mode"
              buttonClassName="rounded-[4px]"
            />
          </div>
          <div className="mx-2 flex items-center gap-2.5 rounded-[4px] bg-ai-tiptap px-3">
            <Search strokeWidth={1.75} size={13} className="shrink-0 text-text-light-gray" />
            <ModalInput
              id="switch-account-filter"
              value={keyword}
              placeholder="Filter accounts or actions"
              aria-label="Filter accounts or actions"
              onChange={(event) => { setKeyword(event.target.value); setMovedIndex(null); }}
              onBlur={undefined}
              className="px-0"
            />
          </div>
          {error && <p className="px-4 pt-2 text-content text-destructive" role="alert">{error}</p>}
          <ModalListContainer id="switch-account-list" className="max-h-[364px] pb-1.5">
            {visibleRows.map((row, index) => {
              const { account } = row;
              const startsGroup = index === 0 || Boolean(visibleRows[index - 1].account) !== Boolean(account);
              return (
                <React.Fragment key={row.key}>
                  {startsGroup && (
                    <li className="px-4 pt-2.5 pb-1 text-text-light-gray font-semibold text-micro uppercase tracking-wider">
                      {account ? "Accounts" : "Actions"}
                    </li>
                  )}
                  <ModalRowElementContainer
                    id={`switch-account-row-${index}`}
                    index={index}
                    isSelected={selectedIndex === index}
                    aria-current={account && account.id === activeId ? "true" : undefined}
                    onMouseMove={() => setMovedIndex(index)}
                    onClick={() => row.select(false)}
                    className={account ? "h-auto min-h-[50px] py-2" : undefined}
                  >
                    {account && <UserAvatar alt="" name={row.label} photoURL={account.image} size={32} />}
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
                      <span>{account && switchingToken === account.sessionToken ? "Switching…" : row.label}</span>
                      {account?.name && account.email && (
                        <span className="font-normal text-text-light-gray [overflow-wrap:anywhere]">{account.email}</span>
                      )}
                    </span>
                    {account && account.id === activeId && (
                      <span className="shrink-0 rounded-sm border border-light-black-border-1 px-[5px] py-[2px] text-micro font-medium leading-none text-text-light-gray">Active</span>
                    )}
                    <span className="hidden shrink-0 sm:flex">{row.shortcut.map((key) => <HintKey key={key}>{key}</HintKey>)}</span>
                  </ModalRowElementContainer>
                </React.Fragment>
              );
            })}
            {loading && <li className="px-4 py-2 text-content text-text-light-gray">Loading…</li>}
            {!loading && !visibleRows.length && <li className="px-4 py-3 text-content text-text-light-gray">No matching accounts or actions</li>}
          </ModalListContainer>
          </div>
        </ModalBody>
      </ModalContainerCustom>
    );
};

export default SwitchAccountModal;
