export type ProgressiveTaskRenderMode = "skeleton" | "placeholder" | "task";

export const shouldWarmInitialBoardTasks = ({
  isMobile,
  progressiveRendering,
  sectionNearViewport,
}: {
  isMobile: boolean;
  progressiveRendering: boolean;
  sectionNearViewport: boolean;
}) => !isMobile || !progressiveRendering || sectionNearViewport;

export const getProgressiveTaskRenderMode = ({
  isMobile,
  taskModuleReady,
  taskModuleFailed,
  shouldRenderTask,
}: {
  isMobile: boolean;
  taskModuleReady: boolean;
  taskModuleFailed: boolean;
  shouldRenderTask: boolean;
}): ProgressiveTaskRenderMode => {
  if (!isMobile && !taskModuleReady && !taskModuleFailed) return "skeleton";
  if (taskModuleFailed || !shouldRenderTask) return "placeholder";
  if (!taskModuleReady) return "skeleton";
  return "task";
};

export const getMobileSectionObserverOptions = (
  horizontalScroller: Element | null,
): IntersectionObserverInit => ({
  root: horizontalScroller,
  rootMargin: "0px 160px",
});

export const readyBoardTaskRenderer = <Renderer>({
  fallback,
  loaded,
  ready,
}: {
  fallback: Renderer;
  loaded: Renderer | null | undefined;
  ready: boolean;
}): Renderer => (ready && loaded ? loaded : fallback);

export const boardCardsCanDraw = ({
  seeded,
  cardParts,
}: {
  seeded: boolean;
  cardParts: unknown;
}) => seeded || cardParts !== null;

export const knownSubtaskSetting = <Setting extends string>(
  setting: unknown,
  fromProject: () => Setting,
): Setting => (typeof setting === "string" ? (setting as Setting) : fromProject());
