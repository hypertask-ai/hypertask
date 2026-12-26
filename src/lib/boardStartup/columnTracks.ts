const COLUMN_MAX_WIDTH = 535;

export const reservedColumnTracks = (visibleColumns: number, railShown: boolean) =>
  visibleColumns > 0
    ? `repeat(${visibleColumns}, minmax(${railShown ? 280 : 322}px, ${COLUMN_MAX_WIDTH}px))`
    : undefined;
