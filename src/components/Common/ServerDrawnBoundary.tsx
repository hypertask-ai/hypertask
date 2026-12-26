"use client";

import { Suspense, useState, type ReactNode } from "react";
import { useHydrated } from "@/hooks/General/useHydrated";

export default function ServerDrawnBoundary({ children }: { children: ReactNode }) {
  const hydrated = useHydrated();
  const [drawnByServer] = useState(!hydrated);
  return drawnByServer ? <>{children}</> : <Suspense fallback={<>Loading...</>}>{children}</Suspense>;
}
