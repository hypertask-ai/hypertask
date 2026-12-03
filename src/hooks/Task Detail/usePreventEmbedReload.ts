"use client";

import { useMemo } from "react";

type State = {
  added: boolean;
  interval: false | ReturnType<typeof setInterval>;
  inFrame: boolean;
  callbacks: Array<SetFocusedCallback>;
};

type EnrichedHTMLIFrameElement = HTMLIFrameElement & {
  ___onWindowFocusHandled: boolean;
};

type SetFocusedCallback = (focused?: boolean) => void;

export const usePreventFigmaReload = () => useMemo(() => {
  const state: State = {
    added: false,
    interval: false,
    inFrame: false,
    callbacks: [],
  };

  const onWindowFocus = (newCallback: SetFocusedCallback) => {
    state.callbacks.push(newCallback);
    start();
    return () => {
      state.callbacks = state.callbacks.filter(
        (registeredCallback) => registeredCallback !== newCallback
      );
      stop();
    };
  };

  const frames = new Map<EnrichedHTMLIFrameElement, () => void>();
  const runIFrameCheck = () => {
    const iframes = Array.from(document.getElementsByTagName("iframe"));
    console.debug("Polling iframes... found: ", iframes.length);

    if (iframes && iframes.length > 0) {
      (iframes as EnrichedHTMLIFrameElement[]).forEach((iframe) => {
        if (iframe.___onWindowFocusHandled) {
          return;
        }
        iframe.___onWindowFocusHandled = true;
        const listener = () => { state.inFrame = true; };
        frames.set(iframe, listener);
        for (const event of ["touchend", "mouseup", "focus"]) iframe.addEventListener(event, listener);
      });
    }
  };

  const windowListener = () => {
          if (state.inFrame) {
            state.inFrame = false;
            return;
          } else {
            state.callbacks.forEach((callback) => callback(true));
          }
  };

  const start = () => {
    if (state.interval) {
      clearInterval(state.interval);
    }

    if (typeof window !== "undefined") {
      if (!state.added) {
        state.added = true;
        window.addEventListener("focus", windowListener);
      }
      state.interval = setInterval(runIFrameCheck, 500);
    }
  };

  const stop = () => {
    if (!state.callbacks.length && state.interval) {
      clearInterval(state.interval);
      state.interval = false;
      window.removeEventListener("focus", windowListener);
      state.added = false;
      for (const [frame, listener] of frames) {
        frame.___onWindowFocusHandled = false;
        for (const event of ["touchend", "mouseup", "focus"]) frame.removeEventListener(event, listener);
      }
      frames.clear();
    }
  };

  return { onWindowFocus };
}, []);
