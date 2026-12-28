import { useCallback, type Dispatch, type SetStateAction } from "react";
import {
  myTasksViewAPIRoute,
  myTasksViewsAPIRoute,
} from "@/lib/constants/APIRouteConstants";
import { rememberMyTasksView } from "@/lib/myTasksViewMemory";
import { notifyError } from "@/lib/errors/userError";
import type { UserId } from "@/lib/ids";
import type { IUser } from "@/models/model";
import type { MyTasksSavedView, MyTasksViewConfig } from "@/models/MyTasksView";
import {
  DEFAULT_MY_TASKS_VIEW_CONFIG,
  parseMyTasksViewConfig,
} from "@/models/MyTasksView";

export const responseError = async (response: Response, fallback: string): Promise<Error> => {
  const data = await response.json().catch((error: unknown) => {
    console.warn("[my-tasks-views] Could not parse the error response", error instanceof Error ? error.name : "unknown");
    return null;
  });
  return Object.assign(new Error(typeof data?.error === "string" ? data.error : fallback), { status: response.status, response: { status: response.status, data } });
};

type MyTasksViewActionsInput = {
  activeView: MyTasksSavedView | undefined;
  activeViewId: number | null;
  baselineConfig: MyTasksViewConfig;
  boardParam: string | null;
  currentUser: IUser & { id: UserId };
  pickedView: { current: boolean };
  replaceParams: (changes: { boardId?: number | null; viewId: number | null }) => void;
  saveRequestToken: { current: number };
  setActiveViewId: Dispatch<SetStateAction<number | null>>;
  setFilterOpen: Dispatch<SetStateAction<boolean>>;
  setViewBusy: Dispatch<SetStateAction<boolean>>;
  setViewConfig: Dispatch<SetStateAction<MyTasksViewConfig>>;
  setViews: Dispatch<SetStateAction<MyTasksSavedView[]>>;
  updateViewConfig: (next: MyTasksViewConfig | ((current: MyTasksViewConfig) => MyTasksViewConfig)) => void;
  viewConfig: MyTasksViewConfig;
  views: MyTasksSavedView[];
};

export function useMyTasksViewActions({ activeView, activeViewId, baselineConfig, boardParam, currentUser, pickedView, replaceParams, saveRequestToken, setActiveViewId, setFilterOpen, setViewBusy, setViewConfig, setViews, updateViewConfig, viewConfig, views }: MyTasksViewActionsInput) {
  const selectView = (viewId: number | null) => {
    pickedView.current = true;
    rememberMyTasksView(currentUser.id, {
      viewId, defaultViewId: views.find((view) => view.isDefault)?.id ?? null,
    });
    const view = views.find((candidate) => candidate.id === viewId);
    const nextConfig = parseMyTasksViewConfig(
      view?.config ?? DEFAULT_MY_TASKS_VIEW_CONFIG,
    );
    setActiveViewId(view?.id ?? null);
    updateViewConfig(nextConfig);
    setFilterOpen(false);
    const currentBoardId = boardParam ? Number(boardParam) : null;
    const boardStillVisible =
      currentBoardId === null ||
      nextConfig.boardIds === null ||
      nextConfig.boardIds.includes(currentBoardId);
    replaceParams({
      viewId: view?.id ?? null,
      ...(!boardStillVisible ? { boardId: null } : {}),
    });
  };

  const createView = async (name: string) => {
    setViewBusy(true);
    try {
      const response = await fetch(myTasksViewsAPIRoute, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, config: viewConfig }),
      });
      if (!response.ok) throw await responseError(response, "Unable to create view");
      const body = (await response.json()) as { view: MyTasksSavedView };
      const created = { ...body.view, config: parseMyTasksViewConfig(body.view.config) };
      setViews((current) => [...current, created]);
      setActiveViewId(created.id);
      pickedView.current = true;
      rememberMyTasksView(currentUser.id, { viewId: created.id, defaultViewId: views.find((view) => view.isDefault)?.id ?? null });
      updateViewConfig(created.config);
      replaceParams({ viewId: created.id });
    } catch (error) {
      notifyError(error, { action: "create-my-tasks-view", fallback: "Unable to create view" });
    } finally {
      setViewBusy(false);
    }
  };

  const patchView = async (
    viewId: number,
    update: Partial<Pick<MyTasksSavedView, "name" | "isDefault" | "config">>,
  ): Promise<MyTasksSavedView> => {
    const response = await fetch(myTasksViewAPIRoute(viewId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    });
    if (!response.ok) throw await responseError(response, "Unable to update view");
    const body = (await response.json()) as { view: MyTasksSavedView };
    return { ...body.view, config: parseMyTasksViewConfig(body.view.config) };
  };

  const saveView = async () => {
    if (!activeView) return;
    const requestToken = ++saveRequestToken.current;
    setViewBusy(true);
    try {
      const saved = await patchView(activeView.id, { config: viewConfig });
      setViews((current) =>
        current.map((view) => (view.id === saved.id ? saved : view)),
      );
      if (requestToken !== saveRequestToken.current) return;
      setViewConfig(saved.config);
    } catch (error) {
      if (requestToken === saveRequestToken.current) {
        notifyError(error, { action: "save-my-tasks-view", fallback: "Unable to save view" });
      }
    } finally {
      setViewBusy(false);
    }
  };

  const renameView = async (viewId: number, name: string) => {
    setViewBusy(true);
    try {
      const saved = await patchView(viewId, { name });
      setViews((current) =>
        current.map((view) => (view.id === saved.id ? saved : view)),
      );
    } catch (error) {
      notifyError(error, { action: "rename-my-tasks-view", fallback: "Unable to rename view" });
    } finally {
      setViewBusy(false);
    }
  };

  const setDefaultView = async (viewId: number) => {
    setViewBusy(true);
    try {
      const saved = await patchView(viewId, { isDefault: true });
      rememberMyTasksView(currentUser.id, { viewId, defaultViewId: viewId });
      setViews((current) =>
        current.map((view) => ({
          ...(view.id === saved.id ? saved : view),
          isDefault: view.id === saved.id,
        })),
      );
    } catch (error) {
      notifyError(error, { action: "set-default-my-tasks-view", fallback: "Unable to set default view" });
    } finally {
      setViewBusy(false);
    }
  };

  const deleteView = async (viewId: number) => {
    setViewBusy(true);
    try {
      const response = await fetch(myTasksViewAPIRoute(viewId), {
        method: "DELETE",
      });
      if (!response.ok) throw await responseError(response, "Unable to delete view");
      setViews((current) => current.filter((view) => view.id !== viewId));
      if (activeViewId === viewId) {
        setActiveViewId(null);
        updateViewConfig(parseMyTasksViewConfig(DEFAULT_MY_TASKS_VIEW_CONFIG));
        replaceParams({ viewId: null });
      }
    } catch (error) {
      notifyError(error, { action: "delete-my-tasks-view", fallback: "Unable to delete view" });
    } finally {
      setViewBusy(false);
    }
  };

  const resetView = () => updateViewConfig(baselineConfig);
  const updateViewSort = useCallback(
    (sort: MyTasksViewConfig["sort"]) =>
      updateViewConfig((current) => ({ ...current, sort })),
    [updateViewConfig],
  );

  return { selectView, createView, patchView, saveView, deleteView, renameView, setDefaultView, resetView, updateViewSort };
}
