import { useMemo } from "react";

export function useThemeVisibility() {
  const loaded = true;
  return useMemo(() => ({ restore: true, loaded, system: true, porcelain: true, graphite: true, amoled: true, dia: true }), [loaded]);
}
