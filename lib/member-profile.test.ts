import { BlobRef } from "@atproto/lexicon";
import { CID } from "multiformats/cid";
import { describe, expect, it } from "vitest";
import { graphemeCount, memberImagesFromRecord, NO_MEMBER_IMAGES, pickShownProfile, validateAbout } from "./member-profile";

const cid = CID.parse("bafkreihhpmgmahaxz6qgrpjexfzshwbtx4zwr7ahxiulxd6h5gmz2uf7jy");
const blob = (mimeType = "image/jpeg", size = 50_000) => new BlobRef(cid, mimeType, size);
const record = (fields: Record<string, unknown>) => ({
  $type: "com.foto-log.profile",
  updatedAt: "2026-11-15T12:00:00.000Z",
  ...fields,
});

describe("memberImagesFromRecord", () => {
  it("reads each image with its size", () => {
    const images = memberImagesFromRecord(
      record({
        titleImage: { image: blob(), aspectRatio: { width: 738, height: 60 } },
        wallpaper: { image: blob() },
        wallpaperMode: "fill",
      }),
    );
    expect(images.titleImage).toEqual({ cid: cid.toString(), width: 738, height: 60 });
    expect(images.wallpaper).toEqual({ cid: cid.toString(), width: null, height: null });
    expect(images.wallpaperMode).toBe("fill");
    expect(images.avatar).toBeNull();
  });

  it("defaults the wallpaper to tiling", () => {
    expect(memberImagesFromRecord(record({ wallpaperMode: "sideways" })).wallpaperMode).toBe("tile");
  });

  it("ignores blobs that aren't images or are too big", () => {
    const images = memberImagesFromRecord(
      record({ titleImage: { image: blob("video/mp4") }, avatar: { image: blob("image/png", 2_000_000) } }),
    );
    expect(images.titleImage).toBeNull();
    expect(images.avatar).toBeNull();
  });

  it("treats an invalid record as no images", () => {
    expect(memberImagesFromRecord({ $type: "com.foto-log.profile" })).toEqual(NO_MEMBER_IMAGES);
    expect(memberImagesFromRecord(null)).toEqual(NO_MEMBER_IMAGES);
  });
});

describe("memberImagesFromRecord About Me", () => {
  it("reads the About Me and the choice to hide the bio", () => {
    const r = memberImagesFromRecord(record({ aboutMe: "Hi **there**", hideBio: true }));
    expect(r.aboutMe).toBe("Hi **there**");
    expect(r.hideBio).toBe(true);
  });

  it("treats a blank About Me as unset", () => {
    expect(memberImagesFromRecord(record({ aboutMe: "  \n " })).aboutMe).toBeNull();
    expect(memberImagesFromRecord(record({})).hideBio).toBe(false);
  });
});

describe("pickShownProfile", () => {
  const url = (c: string) => `cdn/${c}`;
  const bsky = { avatar: "https://cdn.bsky.app/a.jpg", description: "My bio" };
  const own = { ...NO_MEMBER_IMAGES, avatar: { cid: "bafyown", width: 400, height: 400 }, aboutMe: "Mine" };

  it("uses the profile's avatar and bio by default", () => {
    expect(pickShownProfile(NO_MEMBER_IMAGES, bsky, url)).toEqual({
      avatar: bsky.avatar,
      about: { text: "My bio", source: "bio" },
    });
  });

  it("prefers what the member set on foto-log", () => {
    expect(pickShownProfile(own, bsky, url)).toEqual({ avatar: "cdn/bafyown", about: { text: "Mine", source: "foto-log" } });
  });

  it("shows no bio when the member hid it", () => {
    expect(pickShownProfile({ ...NO_MEMBER_IMAGES, hideBio: true }, bsky, url).about).toBeNull();
  });

  it("has no fallbacks without a profile (pds.foto-log.com accounts)", () => {
    expect(pickShownProfile(NO_MEMBER_IMAGES, null, url)).toEqual({ avatar: null, about: null });
    expect(pickShownProfile(own, null, url).about?.source).toBe("foto-log");
  });
});

describe("validateAbout", () => {
  it("accepts each choice", () => {
    expect(validateAbout("bio", "ignored")).toEqual({ ok: true, value: { bio: true } });
    expect(validateAbout("hidden", undefined)).toEqual({ ok: true, value: { hidden: true } });
    expect(validateAbout("custom", "  Hi\r\nthere  ")).toEqual({ ok: true, value: { aboutMe: "Hi\nthere" } });
  });

  it("refuses an empty or too-long About Me, and unknown choices", () => {
    expect(validateAbout("custom", "   ").ok).toBe(false);
    expect(validateAbout("custom", "a".repeat(2001)).ok).toBe(false);
    expect(validateAbout("custom", "👍🏽".repeat(2000)).ok).toBe(true);
    expect(validateAbout("other", "x").ok).toBe(false);
  });

  it("counts graphemes", () => {
    expect(graphemeCount("👍🏽é")).toBe(2);
  });
});
