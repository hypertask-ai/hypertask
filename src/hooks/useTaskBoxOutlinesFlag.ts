import { useEffect } from "react";

export function useTaskBoxOutlinesFlag() {
  useEffect(() => {
    const root = document.documentElement.dataset;
    root.taskBoxOutlines = "1";
    return () => { delete root.taskBoxOutlines; };
  }, []);
}
