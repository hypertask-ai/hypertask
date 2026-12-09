import type { TutorialContext } from "../tutorialActions";
export const createWorkflowCompletionSteps = (context: TutorialContext) => {
  const {
    activeColumn,
    setActiveTask,
    setBoard,
    setSceneState,
    descriptionEditor,
    isApple,
    exitTutorial,
    controller,
    errorShake,
    updateHint,
    updateScene,
  } = context;
  return {
    scene27: (e: KeyboardEvent) => {
      e.preventDefault();
      if (
        e.key === "Shift" &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        setSceneState((prevState) => ({
          ...prevState,
          scene27: {
            ...prevState.scene27,
            shiftPressed: true,
          },
        }));
        updateHint();
      }
      else if (e.shiftKey && controller[74]?.pressed) {
        setSceneState((prevState) => ({
          ...prevState,
          scene27: {
            jPressed: !prevState.scene27.jPressed,
            shiftPressed: true,
          },
        }));

        setBoard((prev) => {
          const updatedBoard = { ...prev };
          const sections = [...updatedBoard.sections];
          const currentSection = { ...sections[activeColumn] };
          const updatedCurrentTasks = [
            currentSection.tasks[1],
            currentSection.tasks[0],
            ...currentSection.tasks.slice(2),
          ];
          const updatedCurrentSection = {
            ...currentSection,
            tasks: updatedCurrentTasks,
          };
          const updatedSections = [
            ...sections.slice(0, activeColumn),
            updatedCurrentSection,
            ...sections.slice(activeColumn + 1),
          ];

          const newBoard = { ...updatedBoard, sections: updatedSections };
          return newBoard;
        });
        updateScene(undefined, false, undefined);
        setActiveTask((prev) => prev + 1);
      } else {
        errorShake();
      }
    },
    scene28: (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Enter") {
        setSceneState((prevState) => ({
          ...prevState,
          scene28: !prevState.scene28,
        }));
        updateScene("taskDetail", true, undefined);
      } else {
        errorShake();
      }
    },
    scene29: (e: KeyboardEvent) => {
      e.preventDefault();
      if (
        e.key === "Control" &&
        e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        setSceneState((prevState) => ({
          ...prevState,
          scene29: {
            ...prevState.scene29,
            ctrlPressed: true,
          },
        }));
        updateHint();
      }
      else if (controller[68]?.pressed && e.ctrlKey) {
        setSceneState((prevState) => ({
          ...prevState,
          scene29: {
            dPressed: !prevState.scene29.dPressed,
            ctrlPressed: true,
          },
        }));

        if (descriptionEditor) descriptionEditor.commands.focus("end");
        updateScene(undefined, false, undefined);
      } else {
        errorShake();
      }
    },
    scene30: (e: KeyboardEvent) => {
      var cmdControl = isApple ? "Meta" : "Control";
      var cmdControlKey = isApple ? e.metaKey : e.ctrlKey;
      var notCmdControl = isApple ? e.ctrlKey : e.metaKey;
      e.preventDefault();
      if (
        e.key === cmdControl &&
        cmdControlKey &&
        !e.shiftKey &&
        !e.altKey &&
        !notCmdControl
      ) {
        e.preventDefault();
        setSceneState((prevState) => ({
          ...prevState,
          scene30: {
            ...prevState.scene30,
            ctrlPressed: true,
          },
        }));
        updateHint();
      }
      else if (cmdControlKey && controller[74]?.pressed) {
        setSceneState((prevState) => ({
          ...prevState,
          scene30: {
            jPressed: !prevState.scene30.jPressed,
            ctrlPressed: true,
          },
        }));
        updateScene(undefined, false, undefined);
      } else if (cmdControlKey && !controller[74]?.pressed) {
        errorShake();
      }
    },
    scene31: (e: KeyboardEvent) => { },
    scene32: (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") {
        updateScene("end", true, undefined);
      } else {
        errorShake();
      }
    },
    scene33: (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.keyCode === 13) {
        exitTutorial();
      }
    },
  };
};
