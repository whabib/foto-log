import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makeThumbnail, THUMB_SIZE } from "./blob-thumb";

async function image(width: number, height: number, format: "png" | "jpeg" | "gif"): Promise<Uint8Array> {
  const img = sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } });
  return new Uint8Array(await img.toFormat(format).toBuffer());
}

describe("makeThumbnail", () => {
  it("scales a large image to fit, as a JPEG", async () => {
    const out = await makeThumbnail(await image(2000, 1000, "png"));
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(THUMB_SIZE);
    expect(meta.height).toBe(THUMB_SIZE / 2);
    expect(meta.exif).toBeUndefined();
  });

  it("never enlarges a small image", async () => {
    const meta = await sharp(await makeThumbnail(await image(300, 200, "gif"))).metadata();
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });

  it("applies the EXIF orientation", async () => {
    // 400×200 stored, orientation 6 (rotate 90° clockwise to show): shown 200×400.
    const rotated = new Uint8Array(
      await sharp({ create: { width: 400, height: 200, channels: 3, background: "#123456" } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .toBuffer(),
    );
    const meta = await sharp(await makeThumbnail(rotated)).metadata();
    expect([meta.width, meta.height]).toEqual([200, 400]);
    expect(meta.orientation).toBeUndefined();
  });

  it("throws on bytes that aren't an image", async () => {
    await expect(makeThumbnail(new Uint8Array([0xff, 0xd8, 0xff, 0, 1, 2]))).rejects.toThrow();
  });
});
