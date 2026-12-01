import { useEffect, useState } from "react";
import { getActiveAccountId, listAccounts, mergeCurrentAccount, switchAccount, type SwitchAccount } from "@/lib/auth/accounts";
import { runAccountSwitchShortcut } from "@/lib/keyboard/accountSwitchShortcut";

const AccountSwitchShortcut = () => {
  const [accounts, setAccounts] = useState<SwitchAccount[]>([]);
  const [listVersion, setListVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    void listAccounts().then((list) => {
      if (alive) setAccounts(mergeCurrentAccount(list));
    });
    return () => {
      alive = false;
    };
  }, [listVersion]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const switching = runAccountSwitchShortcut({
        event,
        enabled: true,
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
  }, [accounts]);

  return null;
};

export default AccountSwitchShortcut;
