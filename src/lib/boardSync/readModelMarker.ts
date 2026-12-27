const MARKER_KEY = "ht_board_read_model_seen";

export const hasBoardReadModelMarker = (): boolean => {
  try {
    return globalThis.localStorage?.getItem(MARKER_KEY) === "1";
  } catch (error) {
    console.warn("[boardReadModelMarker] Could not read the marker", error instanceof Error ? error.message : "unknown");
    return true;
  }
};

export const setBoardReadModelMarker = (): void => {
  try {
    globalThis.localStorage?.setItem(MARKER_KEY, "1");
  } catch (error) {
    console.warn("[boardReadModelMarker] Could not set the marker", error instanceof Error ? error.message : "unknown");
  }
};

export const clearBoardReadModelMarker = (): void => {
  try {
    globalThis.localStorage?.removeItem(MARKER_KEY);
  } catch (error) {
    console.warn("[boardReadModelMarker] Could not clear the marker", error instanceof Error ? error.message : "unknown");
  }
};
