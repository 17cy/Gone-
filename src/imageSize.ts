/**
 * Width and height of a JPEG, PNG or WebP image from its bytes, without decoding it.
 * Null when the format isn't recognised (callers then let the image through).
 */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  try {
    // PNG: IHDR right after the signature.
    if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    // WebP (RIFF....WEBP), lossy/lossless/extended.
    if (b.length >= 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
      const kind = b.toString("ascii", 12, 16);
      if (kind === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") {
        const v = b.readUInt32LE(21);
        return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 };
      }
      if (kind === "VP8X") return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
      return null;
    }
    // JPEG: walk the segments to the first start-of-frame.
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = b[i + 1];
        if (marker === 0xff || marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += marker === 0xff ? 1 : 2;
          continue;
        }
        const len = b.readUInt16BE(i + 2);
        const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (sof) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
        i += 2 + len;
      }
    }
  } catch {
    /* truncated file */
  }
  return null;
}

/** eBay refuses photos smaller than this on the longest side. */
export const EBAY_MIN_PHOTO_PX = 500;

export const tooSmallForEbay = (b: Buffer) => {
  const s = imageSize(b);
  return s != null && Math.max(s.width, s.height) < EBAY_MIN_PHOTO_PX;
};
