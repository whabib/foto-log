import "server-only";
import { decodeFirst } from "cborg";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { cache } from "react";
import { forgetBlobAccess } from "@/lib/blob-proxy-server";
import { invalidateAccountImages, invalidateImage } from "@/lib/cdn-cache-server";
import { getDb } from "@/lib/db";
import { appState, member, moderationLabel, moderationOverride, photoIndex } from "@/lib/db/schema";
import {
  type ActiveLabel,
  BSKY_MODERATION_DID,
  BSKY_MODERATION_URL,
  actionForValue,
  type Label,
  labelSubject,
  type LabelFrame,
  type Moderation,
  moderationFor,
  type OverrideAction,
  parseLabel,
  parseLabelFrame,
  type RawLabel,
} from "@/lib/moderation";
import { PHOTO_COLLECTION } from "@/lib/photo-record";
import { log } from "@/lib/log";

const CURSOR_KEY = "label_cursor";
/** How long one run may read the label stream. */
const STREAM_MS = 20_000;
/** Stop when the stream has been quiet this long: it has sent what it had. */
const IDLE_MS = 3_000;
/** How long one run may spend looking up members' existing labels. */
const LOOKUP_MS = 40_000;
/** Subjects per queryLabels request. */
const QUERY_BATCH = 25;
/** The newest label read being older than this means the stream is behind. */
export const MAX_LABEL_LAG_MS = 15 * 60_000;

const decode = (data: Uint8Array) => decodeFirst(data) as [unknown, Uint8Array];

/**
 * Saves labels about foto-log members (checked per call, so members who
 * joined during a run count): each one adds, replaces or negates the row
 * for its src, subject and value, but only if it's at least as new as what's
 * stored. Labels about anyone else are dropped. Returns how many were saved.
 */
export async function applyLabels(labels: Label[]): Promise<number> {
  if (labels.length === 0) return 0;
  const db = await getDb();
  const dids = [...new Set(labels.map((l) => l.subjectDid))];
  const known = new Set(
    (await db.select({ did: member.did }).from(member).where(inArray(member.did, dids))).map((m) => m.did),
  );
  let applied = 0;
  for (const l of labels) {
    if (!known.has(l.subjectDid)) continue;
    const receivedAt = new Date();
    const changed = await db
      .insert(moderationLabel)
      .values({
        src: l.src,
        uri: l.uri,
        val: l.val,
        neg: l.neg,
        subjectDid: l.subjectDid,
        collection: l.collection,
        rkey: l.rkey,
        cts: l.cts,
        exp: l.exp,
        receivedAt,
      })
      .onConflictDoUpdate({
        target: [moderationLabel.src, moderationLabel.uri, moderationLabel.val],
        set: { neg: l.neg, cts: l.cts, exp: l.exp, receivedAt },
        // An older label (a replay, or a lookup racing the stream) doesn't replace a newer one.
        setWhere: sql`${moderationLabel.cts} <= ${l.cts}`,
      })
      .returning({ uri: moderationLabel.uri });
    if (changed.length > 0 && !l.neg && actionForValue(l.val) === "hide") await dropCachedImages(l.uri);
    applied++;
  }
  return applied;
}

/**
 * After `subject` (an account, or a photo's post or record) is removed:
 * drops its images from this instance's proxy answers and from the CDN,
 * where proxied images are cached for a year.
 */
export async function dropCachedImages(subject: string): Promise<void> {
  const parsed = labelSubject(subject);
  if (!parsed) return;
  if (!parsed.collection) {
    forgetBlobAccess(parsed.did);
    await invalidateAccountImages(parsed.did);
    return;
  }
  const db = await getDb();
  const column = parsed.collection === PHOTO_COLLECTION ? photoIndex.rkey : photoIndex.postRkey;
  const photos = await db
    .select({ imageCid: photoIndex.imageCid })
    .from(photoIndex)
    .where(and(eq(photoIndex.did, parsed.did), eq(column, parsed.rkey ?? "")));
  for (const p of photos) await invalidateImage(parsed.did, p.imageCid);
}

async function readState(key: string): Promise<string | null> {
  const db = await getDb();
  const [row] = await db.select().from(appState).where(eq(appState.key, key)).limit(1);
  return row?.value ?? null;
}

async function writeState(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db
    .insert(appState)
    .values({ key, value })
    .onConflictDoUpdate({ target: appState.key, set: { value, updatedAt: new Date() } });
}

export type StreamRead = {
  frames: number;
  applied: number;
  cursor: number | null;
  stoppedBy: "quiet" | "time" | "error";
  /** The stream said the saved cursor was older than what it keeps. */
  outdated: boolean;
  /** When the newest label read was made, to tell how far behind the stream is. */
  newest: Date | null;
};

/**
 * Reads the label stream from `cursor` (or from now, without one) and
 * applies each frame in order. Stops at the first frame it can't decode or
 * save, so the cursor never moves past a lost frame.
 */
async function readStream(cursor: number | null): Promise<StreamRead> {
  const url = new URL("/xrpc/com.atproto.label.subscribeLabels", BSKY_MODERATION_URL.replace(/^http/, "ws"));
  if (cursor !== null) url.searchParams.set("cursor", String(cursor));
  let frames = 0;
  let applied = 0;
  let last = cursor;
  let outdated = false;
  let newest: Date | null = null;
  let queue = Promise.resolve();
  let failed = false;
  const stoppedBy = await new Promise<StreamRead["stoppedBy"]>((resolve) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = (why: StreamRead["stoppedBy"]) => {
      clearTimeout(idle);
      clearTimeout(deadline);
      ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      resolve(why);
    };
    const deadline = setTimeout(() => finish("time"), STREAM_MS);
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => finish("quiet"), IDLE_MS);
    };
    resetIdle();
    ws.onmessage = (event) => {
      resetIdle();
      let frame: LabelFrame;
      try {
        frame = parseLabelFrame(new Uint8Array(event.data as ArrayBuffer), decode);
      } catch (err) {
        log.warn("Couldn't decode a label frame; the next run retries from the last saved one", { cursor: last, err });
        failed = true;
        finish("error");
        return;
      }
      if (frame.kind === "error") {
        log.warn("The label stream sent an error", { error: frame.error, message: frame.message });
        finish("error");
        return;
      }
      if (frame.kind === "info") {
        if (frame.name === "OutdatedCursor") outdated = true;
        log.info("The label stream sent a notice", { name: frame.name, message: frame.message });
        return;
      }
      if (frame.kind !== "labels") return;
      frames++;
      const { seq } = frame;
      const labels = frame.labels.map((l) => parseLabel(l)).filter((l): l is Label => l !== null);
      for (const l of labels) if (!newest || l.cts > newest) newest = l.cts;
      queue = queue.then(async () => {
        if (failed) return;
        try {
          applied += await applyLabels(labels);
          last = seq;
        } catch (err) {
          failed = true;
          log.error("Couldn't save moderation labels", { seq, err });
        }
      });
    };
    ws.onerror = () => finish("error");
    ws.onclose = () => finish("error");
  });
  await queue;
  return { frames, applied, cursor: last, stoppedBy: failed ? "error" : stoppedBy, outdated, newest };
}

export type LabelCatchUp = StreamRead & {
  /** Members whose existing labels were looked up this run. */
  looked: number;
  /** Members still waiting for that lookup. */
  pending: number;
};

/**
 * One run of label syncing, in the index tick. First the stream, from the
 * saved cursor (or from now, the first time), saving the new cursor. Then,
 * once there is a cursor, existing labels for members not checked yet (new
 * members, or everyone after the stream lost history), within a time
 * budget, each member saved as checked when done. Lookups come after the
 * stream has started, and labels only replace older ones, so a label
 * changed during a lookup is right either way.
 */
export async function catchUpLabels(): Promise<LabelCatchUp> {
  const savedRaw = await readState(CURSOR_KEY);
  const saved = savedRaw !== null && /^\d+$/.test(savedRaw) ? Number(savedRaw) : null;
  const read = await readStream(saved);
  if (read.cursor !== null && read.cursor !== saved) await writeState(CURSOR_KEY, String(read.cursor));
  const db = await getDb();
  if (read.outdated) {
    // Part of the history since the cursor is gone: look everyone up again.
    await db.update(member).set({ labelsCheckedAt: null });
  }
  let looked = 0;
  if (read.cursor !== null) looked = await lookUpPending(Date.now() + LOOKUP_MS);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(member)
    .where(and(isNull(member.labelsCheckedAt), isNotNull(member.backfilledAt)));
  return { ...read, looked, pending: n };
}

/** Members whose photos are indexed but whose existing labels haven't been looked up, until `deadline`. */
async function lookUpPending(deadline: number): Promise<number> {
  const db = await getDb();
  let looked = 0;
  while (Date.now() < deadline) {
    const batch = await db
      .select({ did: member.did })
      .from(member)
      .where(and(isNull(member.labelsCheckedAt), isNotNull(member.backfilledAt)))
      .orderBy(member.did)
      .limit(10);
    if (batch.length === 0) break;
    for (const { did } of batch) {
      if (Date.now() >= deadline) break;
      try {
        await lookUpLabels(did);
        await db.update(member).set({ labelsCheckedAt: new Date() }).where(eq(member.did, did));
        looked++;
      } catch (err) {
        // Left unchecked; the next run tries again.
        log.warn("Couldn't look up a member's moderation labels", { did, err });
        return looked;
      }
    }
  }
  return looked;
}

/** A member's label subjects: their account, and each indexed photo's record and Bluesky post. */
async function subjectsFor(did: string): Promise<string[]> {
  const db = await getDb();
  const photos = await db
    .select({ rkey: photoIndex.rkey, postRkey: photoIndex.postRkey })
    .from(photoIndex)
    .where(eq(photoIndex.did, did));
  return [
    did,
    ...photos.map((p) => `at://${did}/${PHOTO_COLLECTION}/${p.rkey}`),
    ...photos.filter((p) => p.postRkey).map((p) => `at://${did}/app.bsky.feed.post/${p.postRkey}`),
  ];
}

/**
 * Looks up the current labels on a member's account and photos with
 * queryLabels (exact subjects: Bluesky's labeler doesn't take wildcards)
 * and saves them. Labels saved before the lookup that it no longer returns
 * are negated, so this also catches up on removals the stream missed.
 */
export async function lookUpLabels(did: string): Promise<number> {
  const subjects = await subjectsFor(did);
  const db = await getDb();
  const [{ start }] = (await db.execute<{ start: string | Date }>(sql`SELECT now() AS start`)).rows;
  let applied = 0;
  for (let i = 0; i < subjects.length; i += QUERY_BATCH) {
    const batch = subjects.slice(i, i + QUERY_BATCH);
    const current = new Set<string>();
    let cursor: string | undefined;
    do {
      const url = new URL("/xrpc/com.atproto.label.queryLabels", BSKY_MODERATION_URL);
      for (const s of batch) url.searchParams.append("uriPatterns", s);
      url.searchParams.append("sources", BSKY_MODERATION_DID);
      url.searchParams.set("limit", "250");
      if (cursor) url.searchParams.set("cursor", cursor);
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
      if (!res.ok) throw new Error(`queryLabels answered ${res.status}`);
      const body = (await res.json()) as { labels?: RawLabel[]; cursor?: string };
      const labels = (body.labels ?? []).map((l) => parseLabel(l)).filter((l): l is Label => l !== null);
      for (const l of labels) if (!l.neg) current.add(`${l.uri}\n${l.val}`);
      applied += await applyLabels(labels);
      cursor = body.cursor && body.labels?.length ? body.cursor : undefined;
    } while (cursor);
    // Saved before this lookup and not returned by it: no longer active.
    const stale = await db
      .select({ uri: moderationLabel.uri, val: moderationLabel.val })
      .from(moderationLabel)
      .where(
        and(
          eq(moderationLabel.src, BSKY_MODERATION_DID),
          inArray(moderationLabel.uri, batch),
          eq(moderationLabel.neg, false),
          lt(moderationLabel.receivedAt, new Date(start)),
        ),
      );
    for (const s of stale) {
      if (current.has(`${s.uri}\n${s.val}`)) continue;
      await db
        .update(moderationLabel)
        .set({ neg: true, receivedAt: new Date() })
        .where(
          and(
            eq(moderationLabel.src, BSKY_MODERATION_DID),
            eq(moderationLabel.uri, s.uri),
            eq(moderationLabel.val, s.val),
            lt(moderationLabel.receivedAt, new Date(start)),
          ),
        );
      applied++;
    }
  }
  return applied;
}

type Subject = { did: string; postUri?: string | null; recordUri?: string | null };

/** The active labels and overrides on these subjects. */
async function labelsAndOverrides(subjects: string[]) {
  const db = await getDb();
  const [labels, overrides] = await Promise.all([
    db
      .select({ uri: moderationLabel.uri, val: moderationLabel.val })
      .from(moderationLabel)
      .where(
        and(
          inArray(moderationLabel.uri, subjects),
          eq(moderationLabel.neg, false),
          or(isNull(moderationLabel.exp), sql`${moderationLabel.exp} > now()`),
        ),
      ),
    db
      .select({ subject: moderationOverride.subject, action: moderationOverride.action })
      .from(moderationOverride)
      .where(inArray(moderationOverride.subject, subjects)),
  ]);
  return { labels, overrides: new Map(overrides.map((o) => [o.subject, o.action as OverrideAction])) };
}

function pick(labels: ActiveLabel[], overrides: Map<string, OverrideAction>, uris: string[]): Moderation {
  const set = new Set(uris);
  return moderationFor(
    labels.filter((l) => set.has(l.uri)),
    new Map([...overrides].filter(([s]) => set.has(s))),
  );
}

/** What to do with an account's whole fotolog. Cached per request; throws if it can't be checked. */
export const accountModeration = cache(async (did: string): Promise<Moderation> => {
  const { labels, overrides } = await labelsAndOverrides([did]);
  const m = pick(labels, overrides, [did]);
  // Only removal applies to a whole fotolog; a covering label on the account covers each photo instead.
  return m.action === "hide" ? m : { action: "none", values: m.values };
});

/**
 * What to do with each photo, keyed by `recordUri ?? postUri`, given its
 * post's labels, its record's labels and its account's. Throws if it can't
 * be checked, so a page never shows a photo whose labels it couldn't read.
 */
export async function photosModeration(subjects: Subject[]): Promise<Map<string, Moderation>> {
  const out = new Map<string, Moderation>();
  if (subjects.length === 0) return out;
  const uris = new Set<string>();
  for (const s of subjects) {
    uris.add(s.did);
    if (s.postUri) uris.add(s.postUri);
    if (s.recordUri) uris.add(s.recordUri);
  }
  const { labels, overrides } = await labelsAndOverrides([...uris]);
  for (const s of subjects) {
    const own = [s.did, s.postUri, s.recordUri].filter((u): u is string => !!u);
    out.set(s.recordUri ?? s.postUri ?? s.did, pick(labels, overrides, own));
  }
  return out;
}

/**
 * What to do with each guestbook entry, by its post URI: the labels the
 * AppView sent with it (`appViewLabels`), plus foto-log's saved labels on
 * the entry and its author, with admin overrides applied to all of them.
 * Throws if it can't be checked.
 */
export async function entriesModeration(
  entries: { uri: string; did: string; appViewLabels?: string[] }[],
): Promise<Map<string, Moderation>> {
  const out = new Map<string, Moderation>();
  if (entries.length === 0) return out;
  const { labels, overrides } = await labelsAndOverrides([...new Set(entries.flatMap((e) => [e.uri, e.did]))]);
  for (const e of entries) {
    const fromAppView = (e.appViewLabels ?? []).map((val) => ({ uri: e.uri, val }));
    out.set(e.uri, pick([...labels, ...fromAppView], overrides, [e.uri, e.did]));
  }
  return out;
}

/** An admin's override: "show" ignores the subject's labels, "hide" hides it. */
export async function setOverride(subject: string, action: OverrideAction, by: string, note: string | null) {
  const db = await getDb();
  await db
    .insert(moderationOverride)
    .values({ subject, action, by, note, at: new Date() })
    .onConflictDoUpdate({ target: moderationOverride.subject, set: { action, by, note, at: new Date() } });
  log.info("Moderation override set", { subject, action, by });
  if (action === "hide") await dropCachedImages(subject);
}

export async function clearOverride(subject: string, by: string) {
  const db = await getDb();
  await db.delete(moderationOverride).where(eq(moderationOverride.subject, subject));
  log.info("Moderation override cleared", { subject, by });
}

export type ModeratedSubject = {
  subject: string;
  did: string;
  handle: string | null;
  /** The photo's record key, for a label on a photo's post or record. */
  photoRkey: string | null;
  /** Active label values. */
  values: string[];
  newest: Date | null;
  override: { action: OverrideAction; by: string; byHandle: string | null; note: string | null; at: Date } | null;
};

export const MODERATION_PAGE_SIZE = 100;

/**
 * One page of labeled or overridden subjects, newest first, for
 * /admin/moderation, and how many there are. With `search`, only subjects
 * whose URI, DID or handle contains it.
 */
export async function moderatedSubjects(
  page = 1,
  search = "",
): Promise<{ subjects: ModeratedSubject[]; total: number }> {
  const db = await getDb();
  const like = `%${search.trim().replace(/^@/, "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const subjectsSql = sql`
    WITH labeled AS (
      SELECT uri AS subject, subject_did AS did, collection, rkey,
        array_agg(val ORDER BY val) AS vals, max(cts) AS newest
      FROM ${moderationLabel}
      WHERE NOT neg AND (exp IS NULL OR exp > now())
      GROUP BY uri, subject_did, collection, rkey
    ), subjects AS (
      SELECT subject, did, collection, rkey, vals, newest FROM labeled
      UNION ALL
      SELECT o.subject,
        CASE WHEN o.subject LIKE 'did:%' THEN o.subject ELSE split_part(o.subject, '/', 3) END,
        NULLIF(split_part(o.subject, '/', 4), ''), NULLIF(split_part(o.subject, '/', 5), ''), NULL, NULL
      FROM ${moderationOverride} o
      WHERE NOT EXISTS (SELECT 1 FROM labeled l WHERE l.subject = o.subject)
    ), found AS (
      SELECT s.*, m.handle FROM subjects s
      LEFT JOIN ${member} m ON m.did = s.did
      WHERE ${search.trim() ? sql`(s.subject ILIKE ${like} OR m.handle ILIKE ${like})` : sql`TRUE`}
    )`;
  const [{ rows }, { rows: totals }] = await Promise.all([
    db.execute<{
      subject: string;
      did: string;
      handle: string | null;
      photo_rkey: string | null;
      vals: string[] | null;
      newest: string | Date | null;
      o_action: string | null;
      o_by: string | null;
      o_by_handle: string | null;
      o_note: string | null;
      o_at: string | Date | null;
    }>(sql`${subjectsSql}
      SELECT s.subject, s.did, s.handle,
        CASE WHEN s.collection = ${PHOTO_COLLECTION} THEN s.rkey
             WHEN s.collection = 'app.bsky.feed.post' THEN (
               SELECT p.rkey FROM ${photoIndex} p WHERE p.did = s.did AND p.post_rkey = s.rkey LIMIT 1)
        END AS photo_rkey,
        s.vals, s.newest,
        o.action AS o_action, o.by AS o_by, bm.handle AS o_by_handle, o.note AS o_note, o.at AS o_at
      FROM found s
      LEFT JOIN ${moderationOverride} o ON o.subject = s.subject
      LEFT JOIN ${member} bm ON bm.did = o.by
      ORDER BY GREATEST(s.newest, o.at) DESC NULLS LAST, s.subject
      LIMIT ${MODERATION_PAGE_SIZE} OFFSET ${(page - 1) * MODERATION_PAGE_SIZE}`),
    db.execute<{ n: number }>(sql`${subjectsSql} SELECT count(*)::int AS n FROM found`),
  ]);
  return {
    total: totals[0]?.n ?? 0,
    subjects: rows.map((r) => ({
      subject: r.subject,
      did: r.did,
      handle: r.handle,
      photoRkey: r.photo_rkey,
      values: r.vals ?? [],
      newest: r.newest ? new Date(r.newest) : null,
      override:
        r.o_action && r.o_by && r.o_at
          ? {
              action: r.o_action as OverrideAction,
              by: r.o_by,
              byHandle: r.o_by_handle,
              note: r.o_note,
              at: new Date(r.o_at),
            }
          : null,
    })),
  };
}
