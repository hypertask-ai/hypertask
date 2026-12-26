import { useEffect, useState } from "react";
import { getActiveAccountId, listAccounts, mergeCurrentAccount, type SwitchAccount } from "@/lib/auth/accounts";
import { useRememberedAccountSwitch } from "@/lib/auth/accountLastRoute";
import { runAccountSwitchShortcut, takeSwitchConfirmation } from "@/lib/keyboard/accountSwitchShortcut";

export { rememberSwitchConfirmation } from "@/lib/keyboard/accountSwitchShortcut";

export function useAccountSwitchShortcut(enabled: boolean, onSwitched?: (account: SwitchAccount) => void) {
  const [accounts, setAccounts] = useState<SwitchAccount[]>([]);
  const switchToAccount = useRememberedAccountSwitch();
  const [listVersion, setListVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void listAccounts().then((list) => {
      if (alive) setAccounts(mergeCurrentAccount(list));
    });
    return () => {
      alive = false;
    };
  }, [enabled, listVersion]);

  useEffect(() => {
    if (!enabled) return;
    const confirmation = takeSwitchConfirmation();
    if (confirmation) void import("react-hot-toast").then(({ toast }) => toast(confirmation));
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const switchAndConfirm = async (sessionToken: string) => {
      const target = accounts.find((account) => account.sessionToken === sessionToken);
      if (!target) return false;
      const switched = await switchToAccount(target);
      if (switched) onSwitched?.(target);
      return switched;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const switching = runAccountSwitchShortcut({
        event,
        enabled,
        accounts,
        activeId: getActiveAccountId(),
        switchAccount: switchAndConfirm,
      });
      void switching?.then((switched) => {
        if (!switched) setListVersion((version) => version + 1);
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, accounts, onSwitched, switchToAccount]);
}
