import { HTPR_7045_SHORTCUTS_HELP_PHONE_FLAG, HTPR_7564_PHONE_SHORTCUTS_HEADER_FLAG } from "@/lib/flags/keys";
import { HTPR_8929_COLUMN_SELECT_ALL_FLAG } from "@/lib/flags/definitions/htpr-8929-column-select-all";
import { HTPR_8998_TICKET_JUMP_TO_TOP_FLAG } from "@/lib/flags/definitions/htpr-8998-ticket-jump-to-top";
import { HTPR_9078_SIDEBAR_CHAT_SHORTCUTS_FLAG } from "@/lib/flags/definitions/htpr-9078-sidebar-chat-shortcuts";
import { shortcutsPanelRight } from "@/lib/keyboard/sidebarChatTyping";
import { useContext, useEffect, useState } from "react";
import { X } from "lucide-react";
import { useRecoilState, useRecoilValue } from "@/lib/state";
import { appShellRailAtom, showShortcutsAtom } from "@/store";
import BackDropContainer from "./BackDropContainer";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import {
  DIV_ID_CONSTANTS,
  INPUT_ID_CONSTANTS,
} from "@/lib/configs/general.config";
import { addJumpToTopShortcut, getKeyboardShortcuts } from "@/lib/constants/shortcuts";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useFlag } from "@/hooks/useFlag";

const KeyboardShortcuts = () => {
  const shortcutsHelpPhone = useFlag(HTPR_7045_SHORTCUTS_HELP_PHONE_FLAG);
  const phoneShortcutsHeader = useFlag(HTPR_7564_PHONE_SHORTCUTS_HEADER_FLAG);
  const columnSelectAllEnabled = useFlag(HTPR_8929_COLUMN_SELECT_ALL_FLAG);
  const ticketJumpToTop = useFlag(HTPR_8998_TICKET_JUMP_TO_TOP_FLAG);
  const keepChatBesideShortcuts = useFlag(HTPR_9078_SIDEBAR_CHAT_SHORTCUTS_FLAG);
  const panelClassName = "fixed bg-sidebar text-white-black top-0  right-0 w-[26vw] lg:w-min-[30vw] md:w-min-[32vw] overflow-y-auto h-SVH-full z-menu pt-[env(safe-area-inset-top)]";
  const rowClassName = shortcutsHelpPhone
    ? "flex flex-row items-center mb-2 gap-2 max-sm:flex-wrap"
    : "flex flex-row items-center mb-2 gap-2";
  const labelClassName = shortcutsHelpPhone
    ? "w-[60%] font-normal text-content leading-[16.94px] max-sm:w-auto max-sm:flex-[1_0_60%]"
    : "w-[60%] font-normal text-content leading-[16.94px]";
  const keysClassName = shortcutsHelpPhone
    ? "flex gap-1 w-[40%] max-sm:w-auto max-sm:max-w-full max-sm:shrink-0 max-sm:flex-wrap"
    : "flex gap-1 w-[40%]";
  const isApple = useDeviceContext();
  const isMbl = useContext(MobileViewContext);
  const appShellRailOn = useRecoilValue(appShellRailAtom) && !isMbl;
  const historyToggleLabel = "Toggle agent log";
  const [_showShortcuts, setShowShortcuts] = useRecoilState(showShortcutsAtom);
  const [keyword, setKeyword] = useState("");
  const mainData = getKeyboardShortcuts(
    isApple,
    appShellRailOn,
    historyToggleLabel,
    true,
    true,
  );
  if (columnSelectAllEnabled) {
    const boardGroup = mainData.find((group) => group.title === "Board");
    if (boardGroup) {
      boardGroup.sub.push({
        shortTitle: "Select all in this column",
        pressKey: ["SHIFT", "A"],
      });
    }
  }
  if (ticketJumpToTop) addJumpToTopShortcut(mainData);

  const onKeyChange = (e: any) => {
    setKeyword(e.target.value);
  };

  const keyPressHandler = (e: any) => {
    const isInputFocused = [
      "input",
      "textarea",
      "textbox",
      "ProseMirror",
    ].includes(document?.activeElement?.tagName?.toLowerCase() ?? "");

    if (e.keyCode === KeyCodes.ESCAPE || !isInputFocused) {
      e.preventDefault();
      setShowShortcuts(false);
    }
  };

  const searchTermLower = keyword.toLowerCase();
  const filteredShortcuts = mainData
      .map((group) => {
        if (group.sub) {
          const sectionTitleMatches = group.title
            .toLowerCase()
            .includes(searchTermLower);

          if (sectionTitleMatches) {
            return { ...group, sub: group.sub };
          }

          const filteredshortcuts_ = group.sub.filter((subItem: any) =>
            subItem.shortTitle
              .toLowerCase()
              .includes(searchTermLower)
          );

          if (filteredshortcuts_.length > 0) {
            return { ...group, sub: filteredshortcuts_ };
          }

          return null;
        }

        return group;
      })
      .filter(Boolean);

  function handleClick(event: any) {
    try {
      const container = document?.getElementById(
        DIV_ID_CONSTANTS.keyboardShortcuts
      );
      if (!container || !_showShortcuts) return;
      const isClickInside = container?.contains(event?.target);

      if (!isClickInside) {
        console.log("Clicked outside the container");
        setShowShortcuts(false);
      }
    } catch (error) {
      console.log("🚀 ~ document.addEventListener ~ error:", error);
    }
  }

  useEffect(() => {
    document.addEventListener("keydown", keyPressHandler);
    document.addEventListener("click", handleClick);
    return () => {
      document.removeEventListener("keydown", keyPressHandler);
      document.removeEventListener("click", handleClick);
    };
  }, [keyPressHandler, keyword]);

  return (
    <BackDropContainer className={phoneShortcutsHeader ? "max-sm:!z-toast" : undefined}>
      <div
        id={DIV_ID_CONSTANTS.keyboardShortcuts}
        style={keepChatBesideShortcuts ? { fontSize: 14, right: shortcutsPanelRight(true) } : { fontSize: 14 }}
        className={shortcutsHelpPhone
          ? `${panelClassName} max-sm:w-full max-sm:pl-[env(safe-area-inset-left)] max-sm:pr-[env(safe-area-inset-right)] max-sm:pb-[env(safe-area-inset-bottom)]`
          : panelClassName}
      >
        <div className={shortcutsHelpPhone ? "max-sm:flex max-sm:items-start" : undefined}>
          <input
            className="text-subheading w-full  sm:text-heading leading-[21.74px] bg-transparent outline-none font-medium px-4 pt-4 placeholder:text-[#8E9093]  "
            id={INPUT_ID_CONSTANTS.KeyboardShortcuts}
            autoFocus
            placeholder="Search"
            autoComplete="off"
            style={{ backgroundColor: "transparent", outline: "none" }}
            onChange={onKeyChange}
            value={keyword}
          />
          {shortcutsHelpPhone && (
            <button
              type="button"
              aria-label="Close keyboard shortcuts"
              className="hidden max-sm:flex h-11 w-11 shrink-0 items-center justify-center mr-4 mt-2 cursor-pointer rounded-sm text-text-light-gray hover:text-white-black outline-none focus-visible:bg-hover-active focus-visible:text-white-black"
              onClick={() => setShowShortcuts(false)}
            >
              <X size={18} strokeWidth={1.75} aria-hidden />
            </button>
          )}
        </div>
        <div className="px-4">
          {filteredShortcuts?.map((section: any, sectionIndex: number) => (
            <div key={sectionIndex}>
              <h3 className="mt-10 mb-3 text-[#8E9093] text-content leading-[21px] font-medium">
                {section?.title}
              </h3>
              {section?.sub?.map((subItem: any, subIndex: number) => (
                <div
                  className={rowClassName}
                  key={subIndex}
                >
                  <p className={labelClassName}>
                    {subItem.shortTitle}
                  </p>
                  <div className={keysClassName}>
                    {subItem.pressKey.map((key: any, keyIndex: number) => (
                      <>
                        {!key ? (
                          <span className="px-[0.5px] font-bold">
                            then
                          </span>
                        ) : (
                          <kbd
                            className={`px-[6px] py-[4px] mx-[1.5px] rounded-[2px]
                            bg-[#4F5765] min-h-[25px] font-normal text-meta leading-[18px] text-white${shortcutsHelpPhone ? " max-sm:shrink-0 max-sm:whitespace-nowrap" : ""}`}
                          >
                            {key}
                          </kbd>
                        )}
                      </>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </BackDropContainer>
  );
};

export default KeyboardShortcuts;
