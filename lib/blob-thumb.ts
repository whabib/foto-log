import sharp from "sharp";

/**
 * The longest side of a thumbnail, in pixels. Thumbnails are shown at up to
 * about 300 CSS pixels (calendar cells on wide screens), so this is sharp
 * at 2x with room to spare.
 */
export const THUMB_SIZE = 640;

/** Largest image, in pixels, that a thumbnail is made from. Guards against decompression bombs. */
const MAX_INPUT_PIXELS = 50_000_000;

/**
 * A JPEG thumbnail of an image blob: turned upright by its EXIF
 * orientation, scaled to fit THUMB_SIZE (never enlarged), with all metadata
 * dropped. Animated images give their first frame. Throws if the image
 * can't be decoded.
 */
export async function makeThumbnail(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const out = await sharp(bytes, { animated: false, limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
  return new Uint8Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
}
