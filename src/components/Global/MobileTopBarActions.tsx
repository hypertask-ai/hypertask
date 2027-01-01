"use client";

import { SlidersHorizontal } from "lucide-react";
import { useSetRecoilState } from "@/lib/state";
import {
  calendarBoardsSidebarOpenAtom,
  showAccountSwitcherAtom,
  showGuestLoginAtom,
} from "@/store";
import type { IUser } from "@/models/model";
import useHypertasksRecoilStates from "@/hooks/RecoilRoot/useHypertasksRecoilStates";
import { MOBILE_TARGET, PRESS_FEEDBACK } from "@/lib/configs/general.config";
import UserAvatar from "@/components/Common/UserAvatar";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7983_FREE_MODE_SIGNUP_FLAG } from "@/lib/flags/definitions/htpr-7983-free-mode-signup";
import CommandDoorButton from "@/components/Common/CommandDoorButton";
import { isGuestUser } from "@/lib/demo/guest";

const MobileTopBarActions = ({
  currentUser,
  onCalendar,
  hideAccount = false,
  hideCommands = false,
}: {
  currentUser: IUser | null;
  onCalendar: boolean;
  hideAccount?: boolean;
  hideCommands?: boolean;
}) => {
  const setCalendarBoardsOpen = useSetRecoilState(
    calendarBoardsSidebarOpenAtom,
  );
  const setShowGuestLogin = useSetRecoilState(showGuestLoginAtom);
  const setShowAccountSwitcher = useSetRecoilState(showAccountSwitcherAtom);
  const freeModeSignupEnabled = useFlag(HTPR_7983_FREE_MODE_SIGNUP_FLAG);
  const guestVisitor = isGuestUser(currentUser);
  const { toggleShowCommands } = useHypertasksRecoilStates();
  const profileLabel = "Switch account";
  const openProfile = () =>
    setShowAccountSwitcher(true);

  return (
    <>
      {freeModeSignupEnabled && guestVisitor && (
        <button
          type="button"
          onClick={() => setShowGuestLogin(true)}
          className="self-center rounded-[5px] bg-white-black px-2 py-1 text-meta font-medium text-white-black-inverted"
        >
          Sign up
        </button>
      )}

      {onCalendar && (
        <button
          type="button"
          aria-label="Filter boards"
          onClick={() => setCalendarBoardsOpen(true)}
          className={`${MOBILE_TARGET} ${PRESS_FEEDBACK} text-white-black`}
        >
          <SlidersHorizontal size={18} strokeWidth={1.75} />
        </button>
      )}

      {!hideCommands && <CommandDoorButton
        variant="bar"
        label="Commands"
        ariaLabel="Commands"
        className={`${MOBILE_TARGET} ${PRESS_FEEDBACK} gap-1 px-1 text-white-black`}
        onClick={() => toggleShowCommands()}
      />}

      {!hideAccount && <button
        type="button"
        aria-label={profileLabel}
        onClick={openProfile}
        className={`${MOBILE_TARGET} ${PRESS_FEEDBACK}`}
      >
        {currentUser && (
          <UserAvatar
            alt={profileLabel}
            name={currentUser.displayName || currentUser.email}
            photoURL={currentUser.photoURL}
            size={28}
            title={currentUser.displayName || currentUser.email}
          />
        )}
      </button>}
    </>
  );
};

export default MobileTopBarActions;
