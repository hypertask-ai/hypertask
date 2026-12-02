import { useEffect, useState } from "react";
import { getActiveAccountId, listAccounts, mergeCurrentAccount, switchAccount, type SwitchAccount } from "@/lib/auth/accounts";
import { runAccountSwitchShortcut } from "@/lib/keyboard/accountSwitchShortcut";

export function useAccountSwitchShortcut(enabled: boolean) {
  const [accounts, setAccounts] = useState<SwitchAccount[]>([]);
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
    const onKeyDown = (event: KeyboardEvent) => {
      const switching = runAccountSwitchShortcut({
        event,
        enabled,
        accounts,
        activeId: getActiveAccountId(),
        switchAccount,
      });
      void switching?.then((switched) => {
        if (!switched) setListVersion((version) => version + 1);
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, accounts]);
}
