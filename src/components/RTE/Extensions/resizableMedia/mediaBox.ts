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

export function fitPicture(naturalWidth: number, naturalHeight: number, containerWidth = 800) {
  const aspectRatio = naturalWidth / naturalHeight;
  if (naturalWidth > naturalHeight) {
    const width = Math.min(naturalWidth, containerWidth);
    const height = Math.round(width / aspectRatio);
    return height > MEDIA_MAX_HEIGHT
      ? { width: Math.round(MEDIA_MAX_HEIGHT * aspectRatio), height: MEDIA_MAX_HEIGHT }
      : { width, height };
  }
  if (naturalHeight > naturalWidth) {
    const height = Math.min(naturalHeight, MEDIA_MAX_HEIGHT);
    const width = Math.round(height * aspectRatio);
    return width > containerWidth
      ? { width: containerWidth, height: Math.round(containerWidth / aspectRatio) }
      : { width, height };
  }
  const side = Math.min(naturalWidth, MEDIA_MAX_HEIGHT, containerWidth);
  return { width: side, height: side };
}
