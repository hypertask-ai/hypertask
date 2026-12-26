import { useLayoutEffect } from "react";

export default function usePublishComposerHeight(height: number) {
  useLayoutEffect(() => {
    const { style } = document.body;
    style.setProperty("--ticket-composer-h", `${height}px`);
    return () => {
      style.removeProperty("--ticket-composer-h");
    };
  }, [height]);
}
