import { useEffect, useState } from "react";
import { getActiveAccountId, listAccounts, mergeCurrentAccount, switchAccount, type SwitchAccount } from "@/lib/auth/accounts";
import { runAccountSwitchShortcut } from "@/lib/keyboard/accountSwitchShortcut";
import { HTPR_9620_ACCOUNT_SWITCH_SHORTCUT_FLAG } from "@/lib/flags/definitions/htpr-9620-account-switch-shortcut";
import { isCommandCenterShortcut, isComposePaletteShortcut } from "@/lib/constants/commandCenterShortcut";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7547_SEARCH_LAZY_CLOSED_FLAG, HTPR_7571_INBOX_CTRLK_CLOSE_FLAG } from "@/lib/flags/keys";
import { useSetRecoilState } from "@/lib/state";
import { showCommandsAtom } from "@/store";
import { CommandMode } from "@/models/enums";

export function useCommandCenterShortcut(
  authenticatedUserId: number | null,
  isApple: boolean,
  pathname: string | null,
  showTrialModal: boolean,
  showEmailVerificationModal: boolean,
  toggleShowCommands: () => void,
) {
  const lazyClosedSearchCommands = useFlag(HTPR_7547_SEARCH_LAZY_CLOSED_FLAG);
  const inboxCtrlKClose = useFlag(HTPR_7571_INBOX_CTRLK_CLOSE_FLAG);
  const setShowCommands = useSetRecoilState(showCommandsAtom);
  const accountSwitchOn = useFlag(HTPR_9620_ACCOUNT_SWITCH_SHORTCUT_FLAG);
  const [switchAccounts, setSwitchAccounts] = useState<SwitchAccount[]>([]);
  const [accountsVersion, setAccountsVersion] = useState(0);
  useEffect(() => {
    if (!accountSwitchOn || authenticatedUserId === null) return;
    let alive = true;
    void listAccounts().then((list) => {
      if (alive) setSwitchAccounts(mergeCurrentAccount(list));
    });
    return () => {
      alive = false;
    };
  }, [accountSwitchOn, authenticatedUserId, accountsVersion]);
  useEffect(() => {
    if (!accountSwitchOn || authenticatedUserId === null) return;
    const handleAccountSwitchShortcut = (e: KeyboardEvent) => {
      const switching = runAccountSwitchShortcut({
        event: e,
        enabled: accountSwitchOn,
        accounts: switchAccounts,
        activeId: getActiveAccountId(),
        switchAccount,
      });
      void switching?.then((switched) => {
        if (!switched) setAccountsVersion((version) => version + 1);
      });
    };
    window.addEventListener("keydown", handleAccountSwitchShortcut, true);
    return () => window.removeEventListener("keydown", handleAccountSwitchShortcut, true);
  }, [accountSwitchOn, authenticatedUserId, switchAccounts]);
  useEffect(() => {
    const handleCommandCenterShortcut = (e: KeyboardEvent) => {
      if (authenticatedUserId === null) return;
      if (showTrialModal || showEmailVerificationModal) return;
      if (isComposePaletteShortcut(e, isApple, pathname)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const fromPendingSearchProxy = lazyClosedSearchCommands && pathname === "/search" && e.code === "KeyK" &&
          (e.target as HTMLElement | null)?.id === "search-command-focus-proxy";
        const fromPendingInboxProxy = inboxCtrlKClose && pathname === "/inbox" && e.code === "KeyK" &&
          (e.target as HTMLElement | null)?.id === "inbox-command-focus-proxy";
        if (fromPendingSearchProxy || fromPendingInboxProxy) {
          setShowCommands((prev) => prev.paletteTab === "search"
            ? { ...prev, show: false }
            : { show: true, mode: CommandMode.Command, paletteTab: "search" });
          return;
        }
        setShowCommands({ show: true, mode: CommandMode.Command, paletteTab: e.code === "KeyJ" ? "compose" : "search" });
        return;
      }
      if (!isCommandCenterShortcut(e, isApple, pathname)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleShowCommands();
    };
    document.addEventListener("keydown", handleCommandCenterShortcut, true);
    return () =>
      document.removeEventListener("keydown", handleCommandCenterShortcut, true);
  }, [
    authenticatedUserId,
    isApple,
    pathname,
    showTrialModal,
    showEmailVerificationModal,
    toggleShowCommands,
    lazyClosedSearchCommands,
    inboxCtrlKClose,
    setShowCommands,
  ]);
}
