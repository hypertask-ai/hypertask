import type { UserId } from "@/lib/ids";
import { featureFlagsForUser } from "@/lib/flags";

export const boardDefaultShowsSubtasks = async (userId: UserId | number): Promise<boolean> => {
  try { return true }
  catch { return false }
};
