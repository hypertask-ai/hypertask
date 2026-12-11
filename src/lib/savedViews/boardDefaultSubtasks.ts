import { featureFlagsForUser } from "@/lib/flags";

export const boardDefaultShowsSubtasks = async (userId: number): Promise<boolean> => {
  try { return true }
  catch { return false }
};
