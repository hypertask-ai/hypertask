"use client";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import actions from "@/utils/undoActions";
import {
  MOBILE_UNDO_ACTION_WINDOW_MS,
  UNDO_ACTION_WINDOW_MS,
  UndoToaster,
} from "@/components/undoToast";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import { canRunUndo, isUndoWindowExpired, UndoTrigger } from "./undoWindow";
import { MobileViewContext } from "@/lib/contexts/mobileContext";

type Mode =
  "UNDO_REMOVE" | "UNDO_INBOX_ARCHIVE" | "UNDO_STAR" | "UNDO_PIN" | "other";

interface UndoContextProps {
  data: any;
  performActionAndStoreUndoData: (
    actionData: any,
    undoText: string,
    undoHandler: any,
  ) => void;
  undoAction: (mode: Mode, actionData: any) => Promise<any> | void;
  undoLatest: () => Promise<boolean>;
  undoData: any[];
}

const UndoContext = createContext<UndoContextProps | undefined>(undefined);

const NOOP_UNDO_CONTEXT: UndoContextProps = {
  data: null,
  performActionAndStoreUndoData: () => {},
  undoAction: () => {},
  undoLatest: async () => false,
  undoData: [],
};

const ActiveUndoProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const isMobile = useContext(MobileViewContext);
  const [data, setData] = useState<any>(null);
  const [undoData, setRenderedUndoData] = useState<any[]>([]);
  const undoDataRef = useRef<any[]>([]);
  const consumedUndoIds = useRef(new Set<string>());
  const inFlightUndoIds = useRef(new Set<string>());
  const expiryTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const commitUndoData = useCallback((update: (items: any[]) => any[]) => {
    const nextItems = update(undoDataRef.current);
    undoDataRef.current = nextItems;
    setRenderedUndoData(nextItems);
  }, []);

  const performActionAndStoreUndoData = useCallback(
    (actionData: any, undoText: string, undoHandler: any) => {
      let pendingUndoData: any;
      const undoWindowMs = isMobile
        ? MOBILE_UNDO_ACTION_WINDOW_MS
        : UNDO_ACTION_WINDOW_MS;
      const scheduleExpiry = (undoId: string, expiresAt: number) => {
        const existingTimer = expiryTimers.current.get(undoId);
        if (existingTimer) clearTimeout(existingTimer);

        const timer = setTimeout(() => {
          expiryTimers.current.delete(undoId);
          if (inFlightUndoIds.current.has(undoId)) return;
          commitUndoData((items) =>
            items.filter((item) => String(item.toastId) !== undoId),
          );
        }, Math.max(0, expiresAt - Date.now()));
        expiryTimers.current.set(undoId, timer);
      };

      const handleUndo = async (
        _actionData: any,
        toastId: string,
        source: UndoTrigger = "toast",
      ) => {
        const undoId = String(toastId);
        if (!canRunUndo(pendingUndoData, source, Date.now())) {
          const expiryTimer = expiryTimers.current.get(undoId);
          if (expiryTimer) clearTimeout(expiryTimer);
          expiryTimers.current.delete(undoId);
          commitUndoData((items) =>
            items.filter((item) => String(item.toastId) !== undoId),
          );
          toast.dismiss(toastId);
          return;
        }
        if (
          consumedUndoIds.current.has(undoId) ||
          inFlightUndoIds.current.has(undoId)
        ) {
          return;
        }

        inFlightUndoIds.current.add(undoId);
        try {
          await undoHandler(pendingUndoData, toastId);

          consumedUndoIds.current.add(undoId);
          const expiryTimer = expiryTimers.current.get(undoId);
          if (expiryTimer) clearTimeout(expiryTimer);
          commitUndoData((items) =>
            items.filter((item) => String(item.toastId) !== undoId),
          );
          const consumedCleanupTimer = setTimeout(() => {
            consumedUndoIds.current.delete(undoId);
            expiryTimers.current.delete(undoId);
          }, undoWindowMs);
          expiryTimers.current.set(undoId, consumedCleanupTimer);
        } catch (error) {
          console.error("Undo action failed", error);
          notifyError(error, { action: "undo-action", fallback: "Undo failed. Please try again." });
          if (isUndoWindowExpired(pendingUndoData, Date.now())) {
            pendingUndoData = {
              ...pendingUndoData,
              expiresAt: Date.now() + undoWindowMs,
            };
            commitUndoData((items) =>
              items.map((item) =>
                String(item.toastId) === undoId ? pendingUndoData : item,
              ),
            );
            scheduleExpiry(undoId, pendingUndoData.expiresAt);
          }
        } finally {
          inFlightUndoIds.current.delete(undoId);
        }
      };
      const toasterId = UndoToaster(
        undoText,
        actionData,
        handleUndo,
        isMobile,
      );
      const undoId = String(toasterId);
      pendingUndoData = {
        ...actionData,
        toastId: toasterId,
        undoHandler: handleUndo,
        expiresAt: Date.now() + undoWindowMs,
      };
      setData(pendingUndoData);
      commitUndoData((prevUndoData) => [...prevUndoData, pendingUndoData]);
      scheduleExpiry(undoId, pendingUndoData.expiresAt);
    },
    [commitUndoData, isMobile],
  );

  const undoAction = useCallback(async (mode: Mode, actionData: any) => {
    setData(actionData);
    commitUndoData((prevUndoData) =>
      prevUndoData.filter((item) =>
        actionData?.toastId === undefined
          ? item !== actionData
          : String(item.toastId) !== String(actionData.toastId),
      ),
    );

    if (mode === "UNDO_REMOVE") {
      const response = await actions.undoTaskDelete(actionData);
      return response;
    } else if (mode === "UNDO_INBOX_ARCHIVE") {
      const response = actions.UndoInboxArchive(actionData);
      return response;
    } else if (mode === "UNDO_STAR") {
      const response = actions.UndoStar(actionData);
      return response;
    } else if (mode === "UNDO_PIN") {
      const response = actions.UndoPin(actionData);
      return response;
    } else if (mode === "other") {
      actions.undoTaskCreate(actionData);
    }
  }, [commitUndoData]);

  const undoLatest = useCallback(async () => {
    const pendingUndo = undoDataRef.current[undoDataRef.current.length - 1];
    if (
      !pendingUndo?.undoHandler ||
      isUndoWindowExpired(pendingUndo, Date.now()) ||
      consumedUndoIds.current.has(String(pendingUndo.toastId)) ||
      inFlightUndoIds.current.has(String(pendingUndo.toastId))
    ) {
      return false;
    }

    await pendingUndo.undoHandler(pendingUndo, pendingUndo.toastId, "shortcut");
    return true;
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (!event.ctrlKey && !event.metaKey) ||
        event.shiftKey ||
        typeof event.key !== "string" ||
        event.key.toLowerCase() !== "z"
      ) {
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const inTextEditor =
        Boolean(active) &&
        (active!.tagName === "INPUT" ||
          active!.tagName === "TEXTAREA" ||
          active!.isContentEditable);
      if (inTextEditor) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      void undoLatest().then((didUndo) => {
        if (!didUndo) toast("Nothing to undo");
      });
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [undoLatest]);

  useEffect(
    () => () => {
      expiryTimers.current.forEach((timer) => clearTimeout(timer));
      expiryTimers.current.clear();
      undoDataRef.current = [];
      consumedUndoIds.current.clear();
      inFlightUndoIds.current.clear();
    },
    [],
  );

  const value: UndoContextProps = useMemo(
    () => ({
      data,
      performActionAndStoreUndoData,
      undoAction,
      undoLatest,
      undoData,
    }),
    [data, performActionAndStoreUndoData, undoAction, undoLatest, undoData],
  );

  return <UndoContext.Provider value={value}>{children}</UndoContext.Provider>;
};

const UndoProvider: React.FC<{
  children: React.ReactNode;
  readOnly?: boolean;
}> = ({ children, readOnly }) => {
  if (readOnly) {
    return (
      <UndoContext.Provider value={NOOP_UNDO_CONTEXT}>
        {children}
      </UndoContext.Provider>
    );
  }
  return <ActiveUndoProvider>{children}</ActiveUndoProvider>;
};

const useUndoContext = () => {
  const context = useContext(UndoContext);
  if (!context) {
    throw new Error("useUndoContext must be used within an UndoProvider");
  }
  return context;
};

export { UndoProvider, useUndoContext };
