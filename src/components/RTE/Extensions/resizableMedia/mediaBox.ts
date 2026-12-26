export const MEDIA_MAX_HEIGHT = 320;

const savedSize = (value: unknown) => {
  const size = Number(value);
  return Number.isFinite(size) && size > 0 ? size : null;
};

export function imageBox(savedWidth: unknown, savedHeight: unknown) {
  const width = savedSize(savedWidth);
  const height = savedSize(savedHeight);
  return {
    width: width ?? undefined,
    height: height ?? undefined,
    style: {
      width: width ? `${width}px` : "auto",
      height: height ? `${height}px` : "auto",
      maxHeight: `${Math.max(height ?? 0, MEDIA_MAX_HEIGHT)}px`,
      objectFit: "contain" as const,
    },
  };
}
