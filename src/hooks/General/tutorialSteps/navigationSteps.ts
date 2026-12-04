import { getBoards } from "@/lib/constants/InteractiveOnboarding/constants";
import type { TutorialContext } from "../tutorialActions";
export const createNavigationSteps = (context: TutorialContext) => {
  const {
    displayUser,
    setActiveBoard,
    setActiveColumn,
    activeModalIndex,
    setActiveModalIndex,
    setActiveTask,
    setActiveTaskPage,
    setBoard,
    filteredOptions,
    filteredSideBarOptions,
    setNotifications,
    remindMeModalInput,
    setSceneState,
    sideBarInput,
    isApple,
    pathname,
    controller,
    errorShake,
    updateHint,
    updateScene,
  } = context;
  return {
    scene15: (e: KeyboardEvent) => {
      if (!pathname?.startsWith("/interactive-onboarding/taskDetail")) return;
      e.preventDefault();
      if (e.keyCode === 69) {
        updateScene(undefined, false, undefined);
        setSceneState((prevState) => ({
          ...prevState,
          scene15: !prevState.scene15,
        }));
        setNotifications(
          (prev) => prev.slice(0, -1)
        );
        setActiveTaskPage((prev) => prev + 1);
        setTimeout(() => {
          document
            ?.getElementById("comment-input-interactive")
            ?.scrollIntoView({
              behavior: "smooth",
              block: "center",
            });
        }, 100);
      } else {
        errorShake();
      }
    },
    scene16: (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.keyCode === 72) {
        updateScene(undefined, false, undefined);
        setSceneState((prevState) => ({
          ...prevState,
          scene16: !prevState.scene16,
        }));
        setActiveModalIndex(0);
      } else {
        errorShake();
      }
    },
    scene17: (e: KeyboardEvent) => {
      if (e.keyCode === 40) {
        if (activeModalIndex + 1 <= filteredOptions.length - 1)
          setActiveModalIndex((prev) => prev + 1);
      }
      if (e.keyCode === 38) {
        if (activeModalIndex - 1 >= 0)
          setActiveModalIndex((prev) => prev - 1);
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (
          remindMeModalInput.includes("tomorrow") ||
          filteredOptions[activeModalIndex]?.display === "tomorrow"
        ) {
          setSceneState((prevState) => ({
            ...prevState,
            scene17: !prevState.scene17,
          }));
          setNotifications(
            (prev) => prev.slice(0, -1)
          );
          updateScene("inbox", true, undefined);
        } else {
          errorShake();
        }
      }
    },
    scene18: (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") {
        setSceneState((prevState) => ({
          ...prevState,
          scene18: !prevState.scene18,
        }));
        updateScene("landing", true, 3);
      } else {
        errorShake();
      }
    },
    scene19: (e: KeyboardEvent) => {
      if (!pathname?.startsWith("/interactive-onboarding/landing")) return;

      e.preventDefault();
      var cmdControl = (isApple && e.metaKey) || (!isApple && e.ctrlKey);
      var cmdControlKey = (isApple && "Meta") || (!isApple && "Control");
      if (e.key === cmdControlKey && !e.shiftKey && !e.altKey) {
        setSceneState((prevState) => ({
          ...prevState,
          scene19: {
            ...prevState.scene19,
            cmdCtrlPressed: true,
          },
        }));
        updateHint();
      }
      else if (cmdControl && controller[66]?.pressed) {
        setSceneState((prevState) => ({
          ...prevState,
          scene19: {
            bPressed: !prevState.scene19.bPressed,
            cmdCtrlPressed: true,
          },
        }));
        updateScene(undefined, false, undefined);
      } else {
        errorShake();
      }
    },
    scene20: (e: KeyboardEvent) => {
      if (e.keyCode === 40) {
        if (activeModalIndex + 1 <= filteredSideBarOptions.length - 1)
          setActiveModalIndex((prev) => prev + 1);
      }
      if (e.keyCode === 38) {
        if (activeModalIndex - 1 >= 0)
          setActiveModalIndex((prev) => prev - 1);
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (
          sideBarInput.toLowerCase() === "product backlog" ||
          filteredSideBarOptions[activeModalIndex].title === "Product Backlog"
        ) {
          setSceneState((prevState) => ({
            ...prevState,
            scene20: !prevState.scene20,
          }));
          setActiveBoard((prev) => prev + 1);
          setBoard(getBoards(displayUser)[1]);
          setActiveColumn(0);
          setActiveTask(0);
          setActiveTaskPage(0);
          updateScene(undefined, false, 4);
        } else {
          errorShake();
        }
      }
    },
  };
};
