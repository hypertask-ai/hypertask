import { fitPicture } from "@/components/RTE/Extensions/resizableMedia/mediaBox";

export interface PictureSize {
  width: number;
  height: number;
}

const ascii = (bytes: Buffer, start: number, end: number) => bytes.toString("latin1", start, end);

function isTurnedSideways(exif: Buffer): boolean {
  if (ascii(exif, 0, 6) !== "Exif\0\0") return false;
  const tiff = exif.subarray(6);
  const little = ascii(tiff, 0, 2) === "II";
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const directory = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  const entries = u16(directory);
  for (let index = 0; index < entries; index += 1) {
    const entry = directory + 2 + index * 12;
    if (u16(entry) === 0x0112) return u16(entry + 8) >= 5;
  }
  return false;
}

function jpegSize(bytes: Buffer): PictureSize | null {
  let sideways = false;
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return null;
    if (marker === 0xe1) sideways ||= isTurnedSideways(bytes.subarray(at + 4, at + 2 + length));
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = bytes.readUInt16BE(at + 5);
      const width = bytes.readUInt16BE(at + 7);
      return sideways ? { width: height, height: width } : { width, height };
    }
    at += 2 + length;
  }
  return null;
}

function webpSize(bytes: Buffer): PictureSize | null {
  const kind = ascii(bytes, 12, 16);
  if (kind === "VP8X") return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (kind === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (kind !== "VP8L") return null;
  const packed = bytes.readUInt32LE(21);
  return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
}

function readSize(bytes: Buffer): PictureSize | null {
  if (ascii(bytes, 1, 4) === "PNG") return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (ascii(bytes, 0, 4) === "GIF8") return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return webpSize(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes);
  return null;
}

export function shownPictureSize(bytes: Buffer): PictureSize | null {
  try {
    const size = readSize(bytes);
    return size && size.width > 0 && size.height > 0 ? fitPicture(size.width, size.height) : null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
