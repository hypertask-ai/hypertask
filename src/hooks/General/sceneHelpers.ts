import { tutorialUsers } from "@/lib/constants/InteractiveOnboarding/constants";
import { ITutorialScene } from "@/models/InteractiveOnboarding/model";

export interface IScene {
  sceneState: { [x: string]: any };
  isApple: boolean;
}

export const createContinuationScenes = (
  sceneState: IScene["sceneState"]
): { [key in string]: ITutorialScene } => ({
  0: {
    title: "Welcome to the Practice Board 👋",
    subtitle: [
      {
        type: "text",
        content:
          "Here you will learn the basics of operating Hypertask using keyboard only.",
      },
    ],
    hint: [
      {
        type: "text",
        content: "Hit",
      },
      {
        type: "key",
        content: "Enter",
        active: sceneState.scene0,
        index: 0,
      },
      {
        type: "text",
        content: "to continue.",
      },
    ],
  },
  1: {
    title: "Keyboard shortcuts are the fastest way to use Hypertask 🔥",
    subtitle: [
      {
        type: "text",
        content:
          "After the tutorial you can always just switch to using mouse, but we recommend learning keyboard shortcuts to go twice as fast.",
      },
    ],
    hint: [
      {
        type: "text",
        content: "Hit",
      },
      {
        type: "key",
        content: "Enter",
        active: sceneState.scene1,
        index: 0,
      },
      {
        type: "text",
        content: "to continue.",
      },
    ],
  },
  4: {
    title: "Great! Let's open up a task ✅",
    subtitle: [
      {
        type: "text",
        content: "Just hit",
      },
      {
        type: "key",
        content: "Enter",
      },
    ],
    hint: [
      {
        type: "key",
        content: "ENTER",
        active: sceneState.scene4,
        index: 0,
      },
    ],
  },
  8: {
    title: `Now let's assign user ${tutorialUsers[1].name} to this task 🙋`,
    subtitle: [
      {
        type: "text",
        content: "Just hit",
      },
      {
        type: "key",
        content: "Enter",
      },
    ],
    hint: [
      {
        type: "key",
        content: "ENTER",
        active: sceneState.scene8,
        index: 0,
      },
    ],
  },
  28: {
    title: "Excellent! Let's up open the focused task ✅",
    subtitle: [
      {
        type: "text",
        content: "Just hit",
      },
      {
        type: "key",
        content: "Enter",
      },
    ],
    hint: [
      {
        type: "key",
        content: "ENTER",
        active: sceneState.scene28,
        index: 0,
      },
    ],
  },
  32: {
    title: "Alright you're almost there ⭐️",
    subtitle: [
      {
        type: "text",
        content: "Press",
      },
      {
        type: "key",
        content: "Esc",
      },
      {
        type: "text",
        content: "to continue.",
      },
    ],
    hint: [
      {
        type: "key",
        content: "ESC",
        active: sceneState.scene32,
        index: 0,
      },
    ],
  },
  33: {
    title: "",
    subtitle: [],
    hint: [],
  },
});

export const createSameColumnMoveScenes = (
  sceneState: IScene["sceneState"]
): { [key in string]: ITutorialScene } => ({
  27: {
    title: "You can also move tasks within the same column.",
    subtitle: [
      {
        type: "text",
        content: "Use",
      },
      {
        type: "key",
        content: "Shift+J",
      },
      {
        type: "text",
        content: "and",
      },
      {
        type: "key",
        content: "Shift+K",
      },
      {
        type: "text",
        content: "to move tasks up and down.",
      },
    ],
    hint: [
      {
        type: "key",
        content: "SHIFT",
        active: sceneState.scene27.shiftPressed,
        index: 0,
      },
      {
        type: "text",
        content: "+",
      },
      {
        type: "key",
        content: "J",
        active: sceneState.scene27.jPressed,
        index: 1,
      },
    ],
  },
});

export const createAiWriterScenes = (
  sceneState: IScene["sceneState"],
  isApple: boolean
): { [key in string]: ITutorialScene } => ({
  29: {
    title: "Let's write a description using Hypertask' AI Task Writer 💬",
    subtitle: [
      {
        type: "text",
        content: "Press",
      },
      {
        type: "key",
        content: "Ctrl",
      },
      {
        type: "text",
        content: "+",
      },
      {
        type: "key",
        content: "D",
      },
      {
        type: "text",
        content: "to focus on task description.",
      },
    ],
    hint: [
      {
        type: "key",
        content: "CTRL",
        active: sceneState.scene29.ctrlPressed,
        index: 0,
      },
      {
        type: "text",
        content: "+",
      },
      {
        type: "key",
        content: "D",
        active: sceneState.scene29.dPressed,
        index: 1,
      },
    ],
  },
  30: {
    title: "Now let's open up the AI Task Writer!",
    subtitle: [
      {
        type: "text",
        content: "Press",
      },
      {
        type: "key",
        content: isApple ? "Cmd" : "Ctrl",
      },
      {
        type: "text",
        content: "+",
      },
      {
        type: "key",
        content: "J",
      },
    ],
    hint: [
      {
        type: "key",
        content: isApple ? "CMD" : "CTRL",
        active: sceneState.scene30.ctrlPressed,
        index: 0,
      },
      {
        type: "text",
        content: "+",
      },
      {
        type: "key",
        content: "J",
        active: sceneState.scene30.jPressed,
        index: 1,
      },
    ],
  },
  31: {
    title: "Write a prompt in the AI Task Writer.",
    subtitle: [
      {
        type: "text",
        content: "Hit",
      },
      {
        type: "key",
        content: "Enter",
      },
      {
        type: "text",
        content:
          "to get a response from our AI models. Once you get a response hit",
      },
      {
        type: "key",
        content: "Accept",
      },
      {
        type: "text",
        content: "or",
      },
      {
        type: "key",
        content: "Accept description and task title.",
      },
    ],
    hint: [],
  },
});
