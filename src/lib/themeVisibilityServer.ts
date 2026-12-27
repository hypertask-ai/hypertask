import type { UserId } from "@/lib/ids";

export async function readThemeVisibility(userId: UserId | number) {
  const [system, porcelain, graphite, amoled, dia] = await Promise.all([
        Promise.resolve(true),
        Promise.resolve(true),
        Promise.resolve(true),
        Promise.resolve(true),
        Promise.resolve(true),
      ]);
  return { restore: true, loaded: true, system, porcelain, graphite, amoled, dia };
}
