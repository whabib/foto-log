import sharp from "sharp";

/**
 * The longest side of a thumbnail, in pixels. Thumbnails are shown at up to
 * about 300 CSS pixels (calendar cells on wide screens), so this is sharp
 * at 2x with room to spare.
 */
export const THUMB_SIZE = 640;

/**
 * Largest image, in pixels, that a thumbnail is made from: about 100 MB
 * decoded at worst (JPEGs shrink while decoding and need far less). Guards
 * the 512 MiB Cloud Run instance against huge or decompression-bomb images.
 */
const MAX_INPUT_PIXELS = 25_000_000;

/**
 * Thumbnail requests handled at once, from downloading the blob to making
 * the thumbnail, and how many more may wait (holding nothing but the
 * request). Each cold thumbnail is made once and then cached by the CDN, so
 * this only bounds bursts (a directory page full of new images); past the
 * queue, requests are turned away (ThumbnailBusy) before downloading, and
 * the page falls back to Bluesky's CDN.
 */
const MAX_ACTIVE = 2;
const MAX_WAITING = 24;

// libvips' own cache would keep decoded images around; each blob is made once.
sharp.cache(false);
sharp.concurrency(2);

/** Thrown when too many thumbnails are already being made. */
export class ThumbnailBusy extends Error {
  constructor() {
    super("Too many thumbnails in progress");
  }
}

let active = 0;
const waiting: (() => void)[] = [];

/** Runs `fn` when a slot is free, or throws ThumbnailBusy if the queue is full. */
export async function withThumbnailSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) {
    if (waiting.length >= MAX_WAITING) throw new ThumbnailBusy();
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    active++;
  }
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    // The slot passes straight to the next in line, so `active` stays the same.
    if (next) next();
    else active--;
  }
}

/**
 * A JPEG thumbnail of an image blob: turned upright by its EXIF
 * orientation, scaled to fit THUMB_SIZE (never enlarged), with all metadata
 * dropped. Animated images give their first frame. Throws if the image
 * can't be decoded. Callers hold a slot (withThumbnailSlot).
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
