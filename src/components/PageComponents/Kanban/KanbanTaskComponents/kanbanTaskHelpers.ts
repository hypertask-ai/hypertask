import type { ITask, ITasksPlaylist } from "@/models/model";
import type useCopyURL from "@/hooks/General/useCopyURL";
import type useHypertasksNavigate from "@/hooks/MultiPages/Route/useHypertasksNavigate";
import { CommandMode } from "@/models/enums";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { getTaskShortcutAction } from "@/lib/keyboard/taskShortcuts";
import globalConstants from "@/lib/constants";

type TailHandlers = Pick<
  ReturnType<typeof useCopyURL>,
  | "copyTaskURL"
  | "copyTaskFormattedURL"
  | "copyTitleAndTicketNumber"
  | "copyTicketNumber"
> & Pick<ReturnType<typeof useHypertasksNavigate>, "navigateToTask">;

type TaskShortcutTailContext = TailHandlers & {
  isApple: boolean;
  showCommands: { show: boolean };
  task: ITask;
  sectionIndex: number;
  tasksPlayList: ITasksPlaylist[];
  setTasksPlayList: (tasksPlayList: ITasksPlaylist[]) => void;
  setShowCommands: (commands: { show: boolean; mode: CommandMode }) => void;
  shareTaskHandler: (formatted?: boolean) => unknown;
  handleStarTask: () => unknown;
  addFollowerHandler: () => unknown;
  removeFollowerKanban: (taskId: number) => unknown;
  lastgClick: { current: number | null };
  lastgPress: { current: number | null };
  lastM_APress: { current: number | null };
};

export function runTaskShortcutTail(
  e: KeyboardEvent,
  ctx: TaskShortcutTailContext,
): unknown {
  const { task, navigateToTask } = ctx;
  const cmdControl = (ctx.isApple && e.metaKey) || (!ctx.isApple && e.ctrlKey);
  const taskShortcutAction = getTaskShortcutAction(e, ctx.isApple);

  if (
    taskShortcutAction === "moveColumn" &&
    (!ctx.lastgPress.current ||
      new Date().getTime() - ctx.lastgPress.current >=
        globalConstants.gThenKeyDelay)
  ) {
    const now = new Date().getTime();
    if (ctx.lastM_APress.current && now - ctx.lastM_APress.current < 500) {
      ctx.lastM_APress.current = null;
      return;
    }
    ctx.lastM_APress.current = now;

    e.preventDefault();
    return ctx.setShowCommands({
      show: true,
      mode: CommandMode.MoveToColumn,
    });
  }
  if (taskShortcutAction === "moveBoard") {
    e.preventDefault();
    return ctx.setShowCommands({
      show: true,
      mode: CommandMode.MoveTaskToBoard,
    });
  }

  if (taskShortcutAction === "open" && !ctx.showCommands.show) {
    console.time("EnterPressOnTask");
    if (!task.uniqueIndex) return;
    ctx.setTasksPlayList(ctx.tasksPlayList);
    navigateToTask(task.projectId, task.uniqueIndex, "push", undefined, task);
    console.timeEnd("EnterPressOnTask");
  }

  if (e.keyCode === KeyCodes.M && cmdControl) {
    if (!task.uniqueIndex) return;
    ctx.setTasksPlayList(ctx.tasksPlayList);
    navigateToTask(task.projectId, task.uniqueIndex, "push", `?reply=true`, task);
  }

  if (e.keyCode === KeyCodes.G && e.shiftKey) {
    const now = new Date().getTime();
    if (ctx.lastgClick.current && now - ctx.lastgClick.current < 500) {
      ctx.lastgClick.current = null;
      const tasksList = document.getElementById(
        `tasks-list-${ctx.sectionIndex}`
      )?.children;

      if (tasksList!.length > 0) {
        (tasksList![tasksList!.length - 1] as HTMLElement).focus();
      }
      e.preventDefault();
    } else {
      ctx.lastgClick.current = now;
      setTimeout(() => {
        ctx.lastgClick.current = null;
      }, globalConstants.gThenKeyDelay);
    }
  }

  if (
    e.keyCode === KeyCodes.SEMICOLON &&
    cmdControl &&
    e.shiftKey &&
    !e.altKey
  ) {
    e.preventDefault();
    return ctx.copyTaskURL(task.uniqueIndex, task.projectId);
  }
  if (
    (e.keyCode === KeyCodes.SEMICOLON || e.keyCode === KeyCodes.COMMA) &&
    cmdControl &&
    !e.shiftKey &&
    !e.altKey
  ) {
    e.preventDefault();
    return ctx.copyTaskFormattedURL(
      task.title,
      task.ticketNumber!,
      task.uniqueIndex,
      task.projectId
    );
  }

  if (e.keyCode === KeyCodes.PERIOD && cmdControl && e.shiftKey) {
    e.preventDefault();
    return ctx.shareTaskHandler();
  }

  if (e.keyCode === KeyCodes.PERIOD && cmdControl && !e.shiftKey) {
    e.preventDefault();
    return ctx.shareTaskHandler(true);
  }

  if (e.keyCode === KeyCodes.I && cmdControl && !e.shiftKey) {
    e.preventDefault();
    return ctx.copyTitleAndTicketNumber(task.title, task.ticketNumber!);
  }
  if (e.keyCode === KeyCodes.I && cmdControl && e.shiftKey) {
    e.preventDefault();
    return ctx.copyTicketNumber(task.ticketNumber!);
  }

  if (e.keyCode === KeyCodes.G && !e.shiftKey) {
    const now = new Date().getTime();
    if (ctx.lastgPress.current && now - ctx.lastgPress.current < 500) {
      ctx.lastgPress.current = null;
      const tasksList = document.getElementById(
        `tasks-list-${ctx.sectionIndex}`
      )!.children;
      if (tasksList.length > 0) {
        (tasksList[0] as HTMLElement).focus();
      }
      e.preventDefault();
    } else {
      ctx.lastgPress.current = now;
      setTimeout(() => {
        if (ctx.lastgPress.current === now) ctx.lastgPress.current = null;
      }, globalConstants.gThenKeyDelay);
    }
  }
  if (e.keyCode === KeyCodes.O && e.shiftKey && cmdControl) {
    e.preventDefault();
    return ctx.setShowCommands({
      show: true,
      mode: CommandMode.CreateSubTask,
    });
  }

  if (taskShortcutAction === "star") {
    e.preventDefault();
    return ctx.handleStarTask();
  }

  if (e.keyCode === KeyCodes.F && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    return ctx.addFollowerHandler();
  }

  if (e.keyCode === KeyCodes.F && e.altKey && !e.shiftKey) {
    e.preventDefault();
    return ctx.removeFollowerKanban(task.id);
  }

  if (e.keyCode === KeyCodes.V && e.altKey && !e.shiftKey) {
    if (!task.uniqueIndex) return;
    ctx.setTasksPlayList(ctx.tasksPlayList);
    navigateToTask(task.projectId, task.uniqueIndex, "push", `?audio=true`, task);
  }
  return undefined;
}

type NavigatePage = ReturnType<typeof useHypertasksNavigate>["navigate"];

const G_THEN_KEY_ROUTES: {
  keyCode: number;
  page: Parameters<NavigatePage>[0];
}[] = [
  { keyCode: KeyCodes.A, page: "All Tasks" },
  { keyCode: KeyCodes.C, page: "Calendar" },
  { keyCode: KeyCodes.S, page: "Starred" },
  { keyCode: KeyCodes.P, page: "Pinned" },
  { keyCode: KeyCodes.D, page: "Drafts" },
  { keyCode: KeyCodes.U, page: "Scheduled" },
];

export function runTaskGNavigation(
  e: KeyboardEvent,
  ctx: { lastgPress: { current: number | null }; navigate: NavigatePage },
): boolean {
  const lastPress = ctx.lastgPress.current;
  if (!lastPress) return false;
  const route = G_THEN_KEY_ROUTES.find((entry) => entry.keyCode === e.keyCode);
  if (!route) return false;
  if (new Date().getTime() - lastPress >= 500) return false;
  ctx.lastgPress.current = null;
  ctx.navigate(route.page);
  return true;
}

type MoveItem = (sectionId: number, itemId: number) => Promise<void>;

export async function runTaskMoveShortcut(
  e: KeyboardEvent,
  ctx: {
    sectionId: number;
    taskId: number;
    setMovingItem: (moving: boolean) => void;
    moveItemUp: MoveItem;
    moveItemDown: MoveItem;
    moveItemLeft: MoveItem;
    moveItemRight: MoveItem;
  },
): Promise<boolean> {
  if (!e.shiftKey) return false;
  const handlers: Record<number, MoveItem> = {
    [KeyCodes.K]: ctx.moveItemUp,
    [KeyCodes.ARROW_UP]: ctx.moveItemUp,
    [KeyCodes.J]: ctx.moveItemDown,
    [KeyCodes.ARROW_DOWN]: ctx.moveItemDown,
    [KeyCodes.H]: ctx.moveItemLeft,
    [KeyCodes.ARROW_LEFT]: ctx.moveItemLeft,
    [KeyCodes.L]: ctx.moveItemRight,
    [KeyCodes.ARROW_RIGHT]: ctx.moveItemRight,
  };
  const move = handlers[e.keyCode];
  if (!move) return false;
  e.preventDefault();
  ctx.setMovingItem(true);
  await move(ctx.sectionId, ctx.taskId);
  ctx.setMovingItem(false);
  return true;
}
