import { ModalContainerCustom } from "@/components/Common/CommonModalComponents";
import { ModalHeader, ModalBody } from "reactstrap";
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import UserAvatar from "@/components/Common/UserAvatar";
import { IoIosClose } from "react-icons/io";
import { MdAdd, MdCheckCircle } from "react-icons/md";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useFlag } from "@/hooks/useFlag";
import {
  listAccounts,
  getActiveAccountId,
  mergeCurrentAccount,
  switchAccount,
  addAccount,
  SwitchAccount,
} from "@/lib/auth/accounts";
import { authClient } from "@/lib/auth/betterAuthClient";
import { forgetTicketAccountSwitch, openSwitchedTicketAccount, rememberSwitchedAccount, ticketAccountSwitchStays } from "@/lib/auth/ticketDetailLocator";
import { HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG } from "@/lib/flags/definitions/htpr-9621-auto-switch-account";
import { HTPR_9620_ACCOUNT_SWITCH_SHORTCUT_FLAG } from "@/lib/flags/definitions/htpr-9620-account-switch-shortcut";
import { accountSwitchShortcutLabel } from "@/lib/keyboard/accountSwitchShortcut";

interface ISwitchAccountModal {
  closeHandler: () => void;
}

const SwitchAccountModal: React.FC<ISwitchAccountModal> = ({ closeHandler }) => {
  const isMbl = useContext(MobileViewContext);
  const keepTicket = useFlag(HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG);
  const shortcutHints = useFlag(HTPR_9620_ACCOUNT_SWITCH_SHORTCUT_FLAG);
  const [accounts, setAccounts] = useState<SwitchAccount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [switchingToken, setSwitchingToken] = useState<string | null>(null);
  const activeId = getActiveAccountId();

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
    if (keepTicket && !switchingRef.current) forgetTicketAccountSwitch();
    closeHandler();
  }, [closeHandler, keepTicket]);

  const handleSwitch = useCallback(
    async (account: SwitchAccount) => {
      if (account.id === activeId || !account.sessionToken) {
        dismiss();
        return;
      }

      setError(null);
      setSwitchingToken(account.sessionToken);
      switchingRef.current = true;
      const stay = keepTicket && ticketAccountSwitchStays();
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
        switched = await switchAccount(account.sessionToken);
      }
      if (switched) {
        rememberSwitchedAccount(account.name ?? account.email ?? "Account", account.id);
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
    [activeId, dismiss, keepTicket, refreshAccounts],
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
      void handleSwitch(target);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [handleSwitch, items]);

  return (
    <ModalContainerCustom
      fade={false}
      show={true}
      isOpen={true}
      id="switch-account-modal"
      toggle={dismiss}
      shouldCloseOnClickOutside={true}
      contentClassName="h-full"
      fullScreen={isMbl}
      className="text-dense font-normal sm:max-h-[750px] border-none sm:w-full md:max-w-[380px] sm:min-w-[380px] flex flex-col"
    >
      <ModalHeader className="rounded-none border-b-0 h-[48px] px-5 text-emphasis font-medium [&>*:first-child]:w-full">
        <div className="flex justify-between items-center w-full">
          <span>Switch account</span>
          <IoIosClose
            onClick={dismiss}
            className="cursor-pointer"
            size={25}
          />
        </div>
      </ModalHeader>
      <ModalBody className="w-full border-b-0 border-transparent !px-5 pt-0 pb-5 text-dense">
        <div className="flex flex-col gap-1">
          {loading ? (
            <p className="py-3 font-normal opacity-60">Loading…</p>
          ) : items.length <= 1 ? (
            <p className="py-3 font-normal opacity-80">
              Only this account is signed in. Add another to switch between them.
            </p>
          ) : (
            <p className="pt-1 pb-2 text-meta font-normal opacity-60">
              {shortcutHints ? "Press 1-9 to switch, or Ctrl+Shift+1-9 from anywhere." : "Press 1-9 to switch."}
            </p>
          )}
          {error && (
            <p className="pb-2 font-medium text-red-400" role="alert">
              {error}
            </p>
          )}
          {items.map((acc, idx) => {
            const isActive = acc.id === activeId;
            const label = acc.name ?? acc.email ?? "Account";
            return (
              <button
                key={acc.sessionToken || `current-${acc.id}`}
                disabled={Boolean(switchingToken)}
                onClick={() => void handleSwitch(acc)}
                className="flex items-center gap-3 w-full py-2 rounded-md hover:bg-active-elementBg text-left"
              >
                {idx < 9 ? (
                  <kbd className="text-meta opacity-60 w-4 text-center shrink-0">
                    {idx + 1}
                  </kbd>
                ) : (
                  <span aria-hidden="true" className="w-4 shrink-0" />
                )}
                <UserAvatar
                  alt=""
                  name={label}
                  photoURL={acc.image}
                  size={36}
                  title={label}
                />
                <div className="flex flex-col min-w-0">
                  <span className="font-medium truncate">
                    {switchingToken === acc.sessionToken ? "Switching…" : label}
                  </span>
                  <span className="text-meta font-normal truncate opacity-70">
                    {acc.email}
                  </span>
                </div>
                {shortcutHints && idx < 9 && (
                  <kbd className="ml-auto pl-2 text-meta font-normal opacity-50 shrink-0">
                    {accountSwitchShortcutLabel(idx)}
                  </kbd>
                )}
                {isActive && (
                  <MdCheckCircle
                    className={`${shortcutHints && idx < 9 ? "ml-2" : "ml-auto"} text-hypertasks-ai-purple shrink-0`}
                    size={18}
                  />
                )}
              </button>
            );
          })}
          <button
            onClick={() => addAccount()}
            className="flex items-center gap-3 w-full py-2 mt-1 rounded-md hover:bg-active-elementBg text-left"
          >
            <span aria-hidden="true" className="w-4 shrink-0" />
            <div className="w-9 h-9 rounded-full flex items-center justify-center bg-active-modal-element shrink-0">
              <MdAdd size={20} />
            </div>
            <span className="font-medium">Add account</span>
          </button>
        </div>
      </ModalBody>
    </ModalContainerCustom>
  );
};

export default SwitchAccountModal;
