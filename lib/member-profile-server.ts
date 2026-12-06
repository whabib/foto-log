import "server-only";
import type { BlobRef } from "@atproto/lexicon";
import type { CurrentUser } from "@/lib/auth";
import type { Actor } from "@/lib/identity";
import {
  type MemberImages,
  memberImagesFromRecord,
  NO_MEMBER_IMAGES,
  PROFILE_COLLECTION,
  PROFILE_RKEY,
  type ProfileImageField,
  type ProfileRecord,
} from "@/lib/member-profile";
import { getPool } from "@/lib/db";
import { MAX_IMAGE_BYTES } from "@/lib/photo-record";
import { agentFor, PhotoError } from "@/lib/photos/server";
import { fetchFromRepo } from "@/lib/repo-fetch";
import { TtlCache } from "@/lib/ttl-cache";
import { log } from "@/lib/log";

// Read on every member page view; a member's own changes update it here.
const cache = new TtlCache<string, MemberImages>(60_000, 5000);

/**
 * Keeps member.avatar_cid, the copy of the profile photo that lists of
 * members use, in step with the record. Only touches members' rows.
 */
async function mirrorAvatar(did: string, cid: string | null): Promise<void> {
  try {
    const pool = await getPool();
    await pool.query(`UPDATE member SET avatar_cid = $2 WHERE did = $1 AND avatar_cid IS DISTINCT FROM $2`, [did, cid]);
  } catch (err) {
    log.warn("Couldn't save a member's profile photo for lists", { did, err });
  }
}

/** Reads a member's page images and About Me from their own repo. None if unset, unreadable or invalid. */
export async function getMemberImages(actor: Actor, opts: { fresh?: boolean } = {}): Promise<MemberImages> {
  if (!opts.fresh) {
    const hit = cache.get(actor.did);
    if (hit) return hit.value;
  }
  const url = (pds: URL) => {
    const u = new URL("/xrpc/com.atproto.repo.getRecord", pds);
    u.searchParams.set("repo", actor.did);
    u.searchParams.set("collection", PROFILE_COLLECTION);
    u.searchParams.set("rkey", PROFILE_RKEY);
    return u;
  };
  let images = NO_MEMBER_IMAGES;
  try {
    const { res } = await fetchFromRepo(actor, url);
    if (res.ok) {
      const body = (await res.json()) as { value: unknown };
      const { jsonToLex } = await import("@atproto/lexicon");
      images = memberImagesFromRecord(jsonToLex(body.value));
    } else if (res.status !== 400) {
      // 400 is RecordNotFound: the member hasn't set any images.
      log.warn("Couldn't read member profile record", { did: actor.did, status: res.status });
      return NO_MEMBER_IMAGES;
    }
  } catch (err) {
    log.warn("Couldn't read member profile record", { did: actor.did, err });
    return NO_MEMBER_IMAGES;
  }
  cache.set(actor.did, images);
  await mirrorAvatar(actor.did, images.avatar?.cid ?? null);
  return images;
}

export type ImageUpload = { bytes: Uint8Array; mimeType: string; width: number; height: number };

const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function errorName(err: unknown): string | undefined {
  const e = err as { error?: unknown } | null;
  return typeof e?.error === "string" ? e.error : undefined;
}

function isScopeError(err: unknown): boolean {
  const e = err as { status?: unknown; error?: unknown; message?: unknown } | null;
  return e?.status === 403 || /scope/i.test(String(e?.error ?? "") + String(e?.message ?? ""));
}

/** One image to change: set it to `upload`, or clear it when `upload` is null. */
export type ImageChange = { field: ProfileImageField; upload: ImageUpload | null };

function checkUpload(upload: ImageUpload): void {
  if (!ACCEPTED_TYPES.has(upload.mimeType)) {
    throw new PhotoError("invalid", "Please choose a JPEG, PNG or WebP image.");
  }
  if (upload.bytes.byteLength === 0 || upload.bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new PhotoError("invalid", "The image must be smaller than 1 MB.");
  }
  for (const n of [upload.width, upload.height]) {
    if (!Number.isInteger(n) || n < 1 || n > 10_000) {
      throw new PhotoError("invalid", "The image size looks wrong. Please try another image.");
    }
  }
}

/**
 * Changes the member's com.foto-log.profile record: uploads an image and
 * points its field at it, or clears the field, and/or sets the wallpaper
 * mode. Other fields are kept. Retries if another change lands first.
 */
export async function setMemberImage(
  user: CurrentUser,
  change: ImageChange | null,
  extra: { wallpaperMode?: "tile" | "fill" } = {},
): Promise<void> {
  const upload = change?.upload ?? null;
  if (upload) checkUpload(upload);
  await changeProfileRecord(user, async (agent) => {
    let blob: BlobRef | null = null;
    if (upload) {
      const { data } = await agent.com.atproto.repo.uploadBlob(upload.bytes, { encoding: upload.mimeType });
      blob = data.blob;
    }
    return (next) => {
      if (change && blob && upload) {
        next[change.field] = { image: blob, aspectRatio: { width: upload.width, height: upload.height } };
      } else if (change) {
        delete next[change.field];
      }
      if (extra.wallpaperMode) next.wallpaperMode = extra.wallpaperMode;
    };
  });
}

/**
 * What a member shows as their About Me: their own text (Markdown), their
 * profile's bio, or nothing.
 */
export type AboutChange = { aboutMe: string } | { bio: true } | { hidden: true };

/** Sets the member's About Me on their com.foto-log.profile record. */
export async function setMemberAbout(user: CurrentUser, change: AboutChange): Promise<void> {
  await changeProfileRecord(user, async () => (next) => {
    delete next.aboutMe;
    delete next.hideBio;
    if ("aboutMe" in change) next.aboutMe = change.aboutMe;
    if ("hidden" in change) next.hideBio = true;
  });
}

/** The blob CID of a record's #image, whether it's a BlobRef or its JSON form. */
export function avatarCidOf(image: unknown): string | null {
  const ref = (image as { image?: { ref?: unknown } } | undefined)?.image?.ref;
  if (!ref) return null;
  if (typeof ref === "object" && typeof (ref as { $link?: unknown }).$link === "string") return (ref as { $link: string }).$link;
  const cid = String(ref);
  return cid.startsWith("b") ? cid : null;
}

type Agent = Awaited<ReturnType<typeof agentFor>>;

/**
 * Reads, changes and writes back the member's profile record, keeping fields
 * it doesn't change. `prepare` runs once (to upload a blob, say) and returns
 * the change, which is applied again if another write lands first.
 */
async function changeProfileRecord(
  user: CurrentUser,
  prepare: (agent: Agent) => Promise<(next: Record<string, unknown>) => void>,
): Promise<void> {
  const agent = await agentFor(user.did);
  try {
    const apply = await prepare(agent);
    for (let attempt = 1; ; attempt++) {
      let current: Partial<ProfileRecord> = {};
      let cid: string | null = null;
      try {
        const { data } = await agent.com.atproto.repo.getRecord({
          repo: user.did,
          collection: PROFILE_COLLECTION,
          rkey: PROFILE_RKEY,
        });
        current = data.value as Partial<ProfileRecord>;
        cid = data.cid ?? null;
      } catch (err) {
        if (errorName(err) !== "RecordNotFound") throw err;
      }
      const next: Record<string, unknown> = { ...current, $type: PROFILE_COLLECTION };
      apply(next);
      next.updatedAt = new Date().toISOString();
      try {
        await agent.com.atproto.repo.putRecord({
          repo: user.did,
          collection: PROFILE_COLLECTION,
          rkey: PROFILE_RKEY,
          swapRecord: cid,
          record: next,
        });
      } catch (err) {
        if (errorName(err) === "InvalidSwap" && attempt < 3) continue;
        throw err;
      }
      cache.delete(user.did);
      await mirrorAvatar(user.did, avatarCidOf(next.avatar));
      return;
    }
  } catch (err) {
    if (isScopeError(err)) {
      // Sessions from before this feature didn't ask to write the profile record.
      throw new PhotoError(
        "session_expired",
        "foto-log needs your permission to save your profile. Please sign in again.",
      );
    }
    throw err;
  }
}
