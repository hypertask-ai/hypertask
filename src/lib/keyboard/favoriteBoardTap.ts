import type { ProjectId } from "@/lib/ids";

export const FAVORITE_BOARD_DOUBLE_TAP_MS = 450;
export const FIRST_VIEW_REQUEST_TTL_MS = 15_000;

export type FavoriteBoardTap = { digit: number; at: number };
export type FavoriteBoardTapKind = "single" | "double" | "repeat";
export type FirstViewRequest = { projectId: ProjectId | number; expiresAt: number };

export const readFavoriteBoardTap = (
  previous: FavoriteBoardTap | null,
  { digit, at, repeat }: FavoriteBoardTap & { repeat: boolean },
): { kind: FavoriteBoardTapKind; tap: FavoriteBoardTap | null } => {
  if (repeat) return { kind: "repeat", tap: previous };
  const isDouble =
    previous?.digit === digit &&
    at - previous.at <= FAVORITE_BOARD_DOUBLE_TAP_MS;
  return { kind: isDouble ? "double" : "single", tap: { digit, at } };
};
