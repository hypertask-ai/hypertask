const MARKER_KEY = "ht_board_read_model_seen";

export const hasBoardReadModelMarker = (): boolean => {
  try {
    return globalThis.localStorage?.getItem(MARKER_KEY) === "1";
  } catch {
    return true;
  }
};

export const setBoardReadModelMarker = (): void => {
  try {
    globalThis.localStorage?.setItem(MARKER_KEY, "1");
  } catch (error) {
    console.warn(
      "[board-read-model-marker] marker could not be saved",
      error instanceof Error ? error.message : String(error),
    );
  }
};

export const clearBoardReadModelMarker = (): void => {
  try {
    globalThis.localStorage?.removeItem(MARKER_KEY);
  } catch (error) {
    console.warn(
      "[board-read-model-marker] marker could not be cleared",
      error instanceof Error ? error.message : String(error),
    );
  }
};
