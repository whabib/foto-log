import { describe, expect, it } from "vitest";
import { clampCrop, initialCrop, MAX_ZOOM, panCrop, sourceRect, zoomCrop } from "./square-crop";

describe("square crop", () => {
  it("starts with the largest centered square", () => {
    expect(sourceRect(800, 600, initialCrop(800, 600))).toEqual({ x: 100, y: 0, side: 600 });
    expect(sourceRect(300, 900, initialCrop(300, 900))).toEqual({ x: 0, y: 300, side: 300 });
  });

  it("pans within the image", () => {
    const start = initialCrop(800, 600);
    // Dragging the image right 50 screen px in a 300 px viewport (2 image px per screen px) shows 100 px more on the left.
    expect(sourceRect(800, 600, panCrop(800, 600, start, 50, 0, 300)).x).toBe(0);
    // It can't go past the edge.
    expect(sourceRect(800, 600, panCrop(800, 600, start, 500, 0, 300)).x).toBe(0);
    expect(sourceRect(800, 600, panCrop(800, 600, start, -500, 0, 300)).x).toBe(200);
    // No room to move vertically at zoom 1.
    expect(sourceRect(800, 600, panCrop(800, 600, start, 0, 80, 300)).y).toBe(0);
  });

  it("zooms around the center and stays in range", () => {
    const z = zoomCrop(800, 600, initialCrop(800, 600), 2);
    expect(sourceRect(800, 600, z)).toEqual({ x: 250, y: 150, side: 300 });
    expect(zoomCrop(800, 600, z, 99).zoom).toBe(MAX_ZOOM);
    expect(zoomCrop(800, 600, z, 0.1).zoom).toBe(1);
  });

  it("pulls the square back inside when zooming out near an edge", () => {
    const corner = clampCrop(800, 600, { zoom: 4, cx: 0, cy: 0 });
    expect(sourceRect(800, 600, corner)).toEqual({ x: 0, y: 0, side: 150 });
    expect(sourceRect(800, 600, zoomCrop(800, 600, corner, 1))).toEqual({ x: 0, y: 0, side: 600 });
  });

  it("treats junk as the defaults", () => {
    expect(clampCrop(100, 100, { zoom: NaN, cx: NaN, cy: Infinity })).toEqual({ zoom: 1, cx: 50, cy: 50 });
  });
});
