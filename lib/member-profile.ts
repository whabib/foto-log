import * as Profile from "@/lib/lexicon/types/com/foto-log/profile";
import { MAX_IMAGE_BYTES } from "@/lib/photo-record";

export const PROFILE_COLLECTION = "com.foto-log.profile";
export const PROFILE_RKEY = "self";

export type ProfileRecord = Profile.Record;
export type ProfileImageField = "titleImage" | "wallpaper" | "avatar";
export const PROFILE_IMAGE_FIELDS: readonly ProfileImageField[] = ["titleImage", "wallpaper", "avatar"];

/** An image from the member's profile record, ready to show. */
export type MemberImage = { cid: string; width: number | null; height: number | null };

/** The member page images, and the About Me, from a member's profile record. */
export type MemberImages = {
  titleImage: MemberImage | null;
  wallpaper: MemberImage | null;
  wallpaperMode: "tile" | "fill";
  avatar: MemberImage | null;
  /** What the member wrote about themselves (Markdown), or null to use their profile's bio. */
  aboutMe: string | null;
  /** With no aboutMe: show nothing rather than the profile's bio. */
  hideBio: boolean;
};

export const NO_MEMBER_IMAGES: MemberImages = {
  titleImage: null,
  wallpaper: null,
  wallpaperMode: "tile",
  avatar: null,
  aboutMe: null,
  hideBio: false,
};

/** The longest About Me, in characters (graphemes), as the lexicon allows. */
export const ABOUT_ME_MAX = 2000;
/** The lexicon's limit on an About Me's length in UTF-8 bytes. */
export const ABOUT_ME_MAX_BYTES = 20_000;

/** Where the About Me comes from: the member's own text, their profile's bio, or nowhere. */
export type AboutMode = "custom" | "bio" | "hidden";

/** Counts what a person would call characters (an emoji or accented letter counts once). */
export function graphemeCount(text: string): number {
  return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;
}

/**
 * Checks an About Me choice from the Profile form. A blank text with
 * "custom" means the member's own text is gone: for that, they choose the
 * bio or nothing.
 */
export function validateAbout(
  mode: unknown,
  text: unknown,
): { ok: true; value: { aboutMe: string } | { bio: true } | { hidden: true } } | { ok: false; error: string } {
  if (mode === "bio") return { ok: true, value: { bio: true } };
  if (mode === "hidden") return { ok: true, value: { hidden: true } };
  if (mode !== "custom") return { ok: false, error: "Choose what to show as your About Me." };
  const aboutMe = typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
  if (!aboutMe) return { ok: false, error: "Write something, or choose another option." };
  if (graphemeCount(aboutMe) > ABOUT_ME_MAX || new TextEncoder().encode(aboutMe).length > ABOUT_ME_MAX_BYTES) {
    return { ok: false, error: `Your About Me can be up to ${ABOUT_ME_MAX.toLocaleString("en-US")} characters.` };
  }
  return { ok: true, value: { aboutMe } };
}

function toImage(image: Profile.Image | undefined): MemberImage | null {
  if (!image) return null;
  const blob = image.image;
  // The lexicon validator doesn't check blob types and sizes.
  if (!blob.mimeType.startsWith("image/") || blob.size > MAX_IMAGE_BYTES) return null;
  return {
    cid: blob.ref.toString(),
    width: image.aspectRatio?.width ?? null,
    height: image.aspectRatio?.height ?? null,
  };
}

/**
 * Reads a com.foto-log.profile record (already converted with jsonToLex)
 * into the images to show. Anything invalid is treated as unset.
 */
export function memberImagesFromRecord(record: unknown): MemberImages {
  const result = Profile.validateRecord(record);
  if (!result.success) return NO_MEMBER_IMAGES;
  const r = result.value;
  return {
    titleImage: toImage(r.titleImage),
    wallpaper: toImage(r.wallpaper),
    wallpaperMode: r.wallpaperMode === "fill" ? "fill" : "tile",
    avatar: toImage(r.avatar),
    aboutMe: r.aboutMe?.trim() ? r.aboutMe : null,
    hideBio: r.hideBio === true,
  };
}

/** Where a member's About Me comes from. */
export type AboutSource = "foto-log" | "bio";

/** What foto-log shows for a member: their profile photo and About Me. */
export type ShownProfile = {
  /** Image URL, or null for the placeholder. */
  avatar: string | null;
  /** The About Me text, or null if there's nothing to show. */
  about: { text: string; source: AboutSource } | null;
};

/**
 * Picks what to show for a member: what they set on foto-log, else their
 * profile's avatar and bio. `bluesky` is null for accounts on foto-log's own
 * PDS, which get no fallbacks.
 */
export function pickShownProfile(
  images: Pick<MemberImages, "avatar" | "aboutMe" | "hideBio">,
  bluesky: { avatar: string | null; description: string | null } | null,
  avatarUrl: (cid: string) => string,
): ShownProfile {
  const avatar = images.avatar ? avatarUrl(images.avatar.cid) : (bluesky?.avatar ?? null);
  let about: ShownProfile["about"] = null;
  if (images.aboutMe) about = { text: images.aboutMe, source: "foto-log" };
  else if (!images.hideBio && bluesky?.description) about = { text: bluesky.description, source: "bio" };
  return { avatar, about };
}
