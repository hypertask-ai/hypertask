"use client";

import { createElement } from "react";
import { NOOP_UNDO_CONTEXT, UndoContext } from "@/hooks/General/useUndo";

export default function ReadOnlyUndoProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  return createElement(
    UndoContext.Provider,
    { value: NOOP_UNDO_CONTEXT },
    children,
  );
}
