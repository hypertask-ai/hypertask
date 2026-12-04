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
