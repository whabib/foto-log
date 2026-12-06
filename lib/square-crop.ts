/**
 * The math behind cropping a square from an image: which square of the
 * image is shown, as it's dragged and zoomed. All in image pixels.
 */

/** The most the crop can zoom in, relative to the largest square that fits. */
export const MAX_ZOOM = 4;

/** A square crop: its zoom (1 = the largest square that fits) and its center. */
export type Crop = { zoom: number; cx: number; cy: number };

/** The side of the crop square in image pixels. */
export function cropSide(width: number, height: number, zoom: number): number {
  return Math.min(width, height) / zoom;
}

/** `crop` with its zoom in range and the square kept inside the image. */
export function clampCrop(width: number, height: number, crop: Crop): Crop {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, Number.isFinite(crop.zoom) ? crop.zoom : 1));
  const half = cropSide(width, height, zoom) / 2;
  const clamp = (v: number, max: number) => Math.min(max - half, Math.max(half, Number.isFinite(v) ? v : max / 2));
  return { zoom, cx: clamp(crop.cx, width), cy: clamp(crop.cy, height) };
}

/** The largest centered square. */
export function initialCrop(width: number, height: number): Crop {
  return { zoom: 1, cx: width / 2, cy: height / 2 };
}

/** Moves the crop as the image is dragged `dx`, `dy` screen pixels in a `view`-pixel viewport. */
export function panCrop(width: number, height: number, crop: Crop, dx: number, dy: number, view: number): Crop {
  const perPixel = cropSide(width, height, crop.zoom) / view;
  // Dragging the image right shows more of its left side.
  return clampCrop(width, height, { ...crop, cx: crop.cx - dx * perPixel, cy: crop.cy - dy * perPixel });
}

/** Zooms around the crop's center. */
export function zoomCrop(width: number, height: number, crop: Crop, zoom: number): Crop {
  return clampCrop(width, height, { ...crop, zoom });
}

/** The square of the image to draw: its top-left corner and side, in image pixels. */
export function sourceRect(width: number, height: number, crop: Crop): { x: number; y: number; side: number } {
  const c = clampCrop(width, height, crop);
  const side = cropSide(width, height, c.zoom);
  return { x: c.cx - side / 2, y: c.cy - side / 2, side };
}
