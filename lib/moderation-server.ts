import "server-only";
import { decodeFirst } from "cborg";
import { and, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { cache } from "react";
import { forgetBlobAccess, isRemovedImage } from "@/lib/blob-proxy-server";
import { invalidateAccountImages, invalidateImage } from "@/lib/cdn-cache-server";
import { getDb } from "@/lib/db";
import { appState, member, moderationLabel, moderationOverride, moderationRemovedImage, photoIndex } from "@/lib/db/schema";
import {
  type ActiveLabel,
  BSKY_MODERATION_DID,
  BSKY_MODERATION_URL,
  actionForValue,
  HIDE_VALUES,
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
import { TtlCache } from "@/lib/ttl-cache";

const CURSOR_KEY = "label_cursor";
/** app_state: how many times the stream has started its numbering over, so a lookup can tell if it did meanwhile. */
const RESETS_KEY = "label_resets";
/** How long one run may read the label stream. */
const STREAM_MS = 20_000;
/** How long the stream may take to connect. */
const CONNECT_MS = 10_000;
/** Stop when the stream has been quiet this long: it has sent what it had. */
const IDLE_MS = 3_000;
/** How long one run may spend looking up members' existing labels. */
const LOOKUP_MS = 40_000;
/** Subjects per queryLabels request. */
const QUERY_BATCH = 25;
/** The newest label read being older than this means the stream is behind. */
export const MAX_LABEL_LAG_MS = 15 * 60_000;

const decode = (data: Uint8Array) => decodeFirst(data) as [unknown, Uint8Array];

/** What makes two of the labeler's labels the same one: the subject, the value, and the version it's about. */
function labelKey(l: { uri: string; val: string; cid?: string | null }): string {
  return `${l.uri}\n${l.val}\n${l.cid ?? ""}`;
}

/**
 * Saves labels about foto-log members (checked per call, so members who
 * joined during a run count): each one adds, replaces or negates the row
 * for its src, subject, value and version (cid), but only if it's at least as new as what's
 * stored. Labels about anyone else are dropped. Returns how many were saved.
 */
export async function applyLabels(labels: Label[]): Promise<number> {
  const { applied, removed } = await saveLabels(await getDb(), labels);
  for (const uri of removed) await dropCachedImages(uri);
  return applied;
}

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];

/** applyLabels without its cache clearing, so it can run in a transaction: `removed` is what to clear once it's committed. */
async function saveLabels(db: Pick<Tx, "select" | "insert">, labels: Label[]): Promise<{ applied: number; removed: Set<string> }> {
  const removed = new Set<string>();
  if (labels.length === 0) return { applied: 0, removed };
  const dids = [...new Set(labels.map((l) => l.subjectDid))];
  const known = new Set(
    (await db.select({ did: member.did }).from(member).where(inArray(member.did, dids))).map((m) => m.did),
  );
  let applied = 0;
  for (const l of labels) {
    if (!known.has(l.subjectDid)) continue;
    // The database's clock, which lookUpLabels compares against.
    const receivedAt = sql`now()`;
    const changed = await db
      .insert(moderationLabel)
      .values({
        src: l.src,
        uri: l.uri,
        val: l.val,
        neg: l.neg,
        cid: l.cid,
        subjectDid: l.subjectDid,
        collection: l.collection,
        rkey: l.rkey,
        cts: l.cts,
        exp: l.exp,
        receivedAt,
      })
      .onConflictDoUpdate({
        target: [moderationLabel.src, moderationLabel.uri, moderationLabel.val, moderationLabel.cid],
        set: { neg: l.neg, cts: l.cts, exp: l.exp, receivedAt },
        // An older label (a replay, or a lookup racing the stream) doesn't replace a newer one.
        setWhere: sql`${moderationLabel.cts} <= ${l.cts}`,
      })
      .returning({ uri: moderationLabel.uri });
    if (changed.length > 0 && !l.neg && actionForValue(l.val) === "hide") removed.add(l.uri);
    applied++;
  }
  return { applied, removed };
}

/**
 * Records the images of an account's indexed photos (or just `rkey`) that a
 * label or an admin has removed, in moderation_removed_image. Called when a
 * photo is removed and when one is indexed, since a label can come first. A
 * label on another version of the record or post doesn't count. Returns the
 * images recorded for the first time.
 */
export async function recordRemovedImages(did: string, rkey?: string): Promise<string[]> {
  const db = await getDb();
  const { rows } = await db.execute<{ cid: string }>(sql`
    INSERT INTO moderation_removed_image (did, cid, subject)
    SELECT DISTINCT p.did, p.image_cid, r.subject
    FROM photo_index p
    JOIN (
      SELECT uri AS subject, cid FROM moderation_label
      WHERE subject_did = ${did} AND collection IS NOT NULL AND NOT neg AND (exp IS NULL OR exp > now())
        AND val IN (${sql.join(HIDE_VALUES.map((v) => sql`${v}`), sql`, `)})
      UNION ALL
      SELECT subject, NULL FROM moderation_override
      WHERE action = 'hide' AND split_part(subject, '/', 3) = ${did}
    ) r ON (r.subject = 'at://' || p.did || '/' || ${PHOTO_COLLECTION}::text || '/' || p.rkey AND (r.cid IS NULL OR r.cid = p.cid))
      OR (r.subject = 'at://' || p.did || '/app.bsky.feed.post/' || p.post_rkey
          AND (r.cid IS NULL OR p.post_cid IS NULL OR r.cid = p.post_cid))
    WHERE p.did = ${did} ${rkey === undefined ? sql`` : sql`AND p.rkey = ${rkey}`}
    ON CONFLICT DO NOTHING
    RETURNING cid`);
  return [...new Set(rows.map((r) => r.cid))];
}

/**
 * After `subject` (an account, or a photo's post or record) is removed, or
 * shown or followed again: drops its images from this instance's proxy
 * answers and from the CDN, where proxied images are cached for a day. For
 * a photo, records its image in moderation_removed_image, so the proxy
 * keeps checking it after the photo is unindexed.
 */
export async function dropCachedImages(subject: string): Promise<void> {
  const parsed = labelSubject(subject);
  if (!parsed) return;
  if (!parsed.collection) {
    forgetBlobAccess(parsed.did);
    await invalidateAccountImages(parsed.did);
    return;
  }
  await recordRemovedImages(parsed.did);
  const db = await getDb();
  const column = parsed.collection === PHOTO_COLLECTION ? photoIndex.rkey : photoIndex.postRkey;
  const [photos, known] = await Promise.all([
    db
      .select({ cid: photoIndex.imageCid })
      .from(photoIndex)
      .where(and(eq(photoIndex.did, parsed.did), eq(column, parsed.rkey ?? ""))),
    db
      .select({ cid: moderationRemovedImage.cid })
      .from(moderationRemovedImage)
      .where(eq(moderationRemovedImage.subject, subject)),
  ]);
  for (const cid of new Set([...photos, ...known].map((p) => p.cid))) await invalidateImage(parsed.did, cid);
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
  /** The stream said the saved cursor is ahead of it: it started its numbering over. */
  reset: boolean;
  /** When the newest label saved or passed over this run was made, to tell how far behind the stream is. */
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
  let reset = false;
  let newest: Date | null = null;
  let queue = Promise.resolve();
  let failed = false;
  // Set once the read stops: frames still queued then are left for the next run.
  let closed = false;
  const stoppedBy = await new Promise<StreamRead["stoppedBy"]>((resolve) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = (why: StreamRead["stoppedBy"]) => {
      closed = true;
      clearTimeout(idle);
      clearTimeout(deadline);
      clearTimeout(connecting);
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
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
    const connecting = setTimeout(() => {
      log.warn("The label stream didn't connect in time", { ms: CONNECT_MS });
      finish("error");
    }, CONNECT_MS);
    // Quiet is measured from the connection, so a slow handshake isn't taken for an idle stream.
    ws.onopen = () => {
      clearTimeout(connecting);
      resetIdle();
    };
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
        if (frame.error === "FutureCursor") reset = true;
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
      queue = queue.then(async () => {
        if (failed || closed) return;
        try {
          applied += await applyLabels(labels);
          last = seq;
          for (const l of labels) if (!newest || l.cts > newest) newest = l.cts;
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
  return { frames, applied, cursor: last, stoppedBy: failed ? "error" : stoppedBy, outdated, reset, newest };
}

export type LabelCatchUp = StreamRead & {
  /** Members whose existing labels were looked up this run. */
  looked: number;
  /** Members whose lookup failed this run (left for the next one). */
  lookupsFailed: number;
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
  const db = await getDb();
  // Part of the history since the cursor is gone: look everyone up again.
  // Before the cursor moves on, so a failure here comes back next run.
  const lookUpAgain = { labelsCheckedAt: null, labelsLookupAfter: null };
  if (read.outdated) await db.update(member).set(lookUpAgain);
  if (read.reset) {
    // The saved cursor means nothing in the new numbering. Without one, the
    // next run starts from now, and the lookups fill in what came before.
    // The cursor goes first, so a lookup already under way either finishes
    // before this or can't save (savingLookup).
    await db.transaction(async (tx) => {
      await tx.delete(appState).where(eq(appState.key, CURSOR_KEY));
      await tx
        .insert(appState)
        .values({ key: RESETS_KEY, value: "1" })
        .onConflictDoUpdate({ target: appState.key, set: { value: sql`(${appState.value}::int + 1)::text`, updatedAt: new Date() } });
      // The labeler may have gone back to an older copy of its data, with
      // labels active again that were lifted or had expired since. The rows
      // stay in force until the lookups, but any label now replaces them.
      await tx.update(moderationLabel).set({ cts: new Date(0) }).where(eq(moderationLabel.src, BSKY_MODERATION_DID));
      await tx.update(member).set(lookUpAgain);
    });
    read.cursor = null;
  } else if (read.cursor !== null && read.cursor !== saved) await writeState(CURSOR_KEY, String(read.cursor));
  let looked = 0;
  let lookupsFailed = 0;
  if (read.cursor !== null) ({ looked, failed: lookupsFailed } = await lookUpPending(Date.now() + LOOKUP_MS));
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(member)
    .where(and(isNull(member.labelsCheckedAt), isNotNull(member.backfilledAt)));
  return { ...read, looked, lookupsFailed, pending: n };
}

/**
 * Members whose photos are indexed but whose existing labels haven't been
 * looked up, until `deadline`. A member whose lookup fails is skipped for
 * the rest of the run, so one can't hold up the others, and logged as an
 * ERROR the label alert matches.
 */
async function lookUpPending(deadline: number): Promise<{ looked: number; failed: number }> {
  const db = await getDb();
  let looked = 0;
  const failed: string[] = [];
  while (Date.now() < deadline) {
    const batch = await db
      .select({ did: member.did })
      .from(member)
      .where(
        and(
          isNull(member.labelsCheckedAt),
          isNotNull(member.backfilledAt),
          failed.length > 0 ? notInArray(member.did, failed) : undefined,
        ),
      )
      // Random, so members with very large archives can't keep others waiting.
      .orderBy(sql`random()`)
      .limit(10);
    if (batch.length === 0) break;
    for (const { did } of batch) {
      if (Date.now() >= deadline) break;
      try {
        if (await lookUpLabels(did, deadline)) looked++;
      } catch (err) {
        failed.push(did);
        log.error("Moderation labels: a member's lookup failed", { did, err });
      }
    }
  }
  return { looked, failed: failed.length };
}

/**
 * Right after a new member's photos are indexed at sign-in: looks up their
 * existing labels. Until that finishes, their photos stay out of lists
 * (flagged_photo) and their pages ask the labeler directly (liveLabels). Only once
 * the stream has a cursor, so nothing changed after the lookup is missed;
 * otherwise, and on failure, the index run does it.
 */
export async function checkNewMemberLabels(did: string): Promise<void> {
  try {
    if ((await readState(CURSOR_KEY)) === null) return;
    const db = await getDb();
    const [row] = await db
      .select({ backfilledAt: member.backfilledAt })
      .from(member)
      .where(and(eq(member.did, did), isNull(member.labelsCheckedAt)))
      .limit(1);
    if (!row?.backfilledAt) return;
    await lookUpLabels(did, Date.now() + LOOKUP_MS);
  } catch (err) {
    log.warn("Couldn't look up a new member's moderation labels; the index run will", { did, err });
  }
}

/**
 * A member's label subjects, sorted (so a lookup can resume even if
 * photos came or went since): their account, each
 * indexed photo's record and Bluesky post, and anything else labels were
 * saved on (guestbook replies, or photos no longer indexed).
 */
async function subjectsFor(did: string): Promise<string[]> {
  const db = await getDb();
  const [photos, labeled] = await Promise.all([
    db
      .select({ rkey: photoIndex.rkey, postRkey: photoIndex.postRkey })
      .from(photoIndex)
      .where(eq(photoIndex.did, did)),
    db
      .selectDistinct({ uri: moderationLabel.uri })
      .from(moderationLabel)
      .where(eq(moderationLabel.subjectDid, did)),
  ]);
  return [
    ...new Set([
      did,
      ...photos.map((p) => `at://${did}/${PHOTO_COLLECTION}/${p.rkey}`),
      ...photos.filter((p) => p.postRkey).map((p) => `at://${did}/app.bsky.feed.post/${p.postRkey}`),
      ...labeled.map((l) => l.uri),
    ]),
  ].sort();
}

/** Current labels from Bluesky's labeler on exact subjects (it doesn't take wildcards), within `deadline`. */
async function queryLabels(subjects: string[], deadline: number): Promise<Label[]> {
  const out: Label[] = [];
  let cursor: string | undefined;
  do {
    const left = deadline - Date.now();
    if (left <= 0) throw new LookupDeadline();
    const url = new URL("/xrpc/com.atproto.label.queryLabels", BSKY_MODERATION_URL);
    for (const s of subjects) url.searchParams.append("uriPatterns", s);
    url.searchParams.append("sources", BSKY_MODERATION_DID);
    url.searchParams.set("limit", "250");
    if (cursor) url.searchParams.set("cursor", cursor);
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(Math.min(10_000, left)), cache: "no-store" });
    } catch (err) {
      if (Date.now() >= deadline) throw new LookupDeadline();
      throw err;
    }
    if (!res.ok) throw new Error(`queryLabels answered ${res.status}`);
    const body = (await res.json()) as { labels?: RawLabel[]; cursor?: string };
    out.push(...(body.labels ?? []).map((l) => parseLabel(l)).filter((l): l is Label => l !== null));
    cursor = body.cursor && body.labels?.length ? body.cursor : undefined;
  } while (cursor);
  return out;
}

/** The run's lookup time ran out; the member resumes where it stopped. */
class LookupDeadline extends Error {}

/**
 * Runs one of a lookup's writes in a transaction, unless the label stream
 * started its numbering over since the lookup began, at `resets`: every
 * member is to be looked up again then. Holds the cursor row, so
 * catchUpLabels's reset waits for this and then undoes it.
 */
async function savingLookup<T>(resets: string | null, write: (tx: Tx) => Promise<T>): Promise<T> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [cursor] = await tx.select({ key: appState.key }).from(appState).where(eq(appState.key, CURSOR_KEY)).for("share");
    const [row] = await tx.select({ value: appState.value }).from(appState).where(eq(appState.key, RESETS_KEY));
    if (!cursor || (row?.value ?? null) !== resets) throw new Error("The label stream started over during this lookup");
    return write(tx);
  });
}

/**
 * Looks up the current labels on a member's account and photos, from
 * where the last lookup stopped, and saves them. Labels saved before the lookup that
 * it no longer returns are negated, so this also catches up on removals the
 * stream missed. Saves its progress after each batch; marks the member
 * checked and returns true once every subject is done, or returns false if
 * `deadline` came first.
 */
export async function lookUpLabels(did: string, deadline: number): Promise<boolean> {
  // Before anything else is read, so a reset after this is noticed.
  const resets = await readState(RESETS_KEY);
  const db = await getDb();
  const [row] = await db.select({ after: member.labelsLookupAfter }).from(member).where(eq(member.did, did)).limit(1);
  if (!row) return false;
  const { after } = row;
  const subjects = (await subjectsFor(did)).filter((s) => after === null || s > after);
  const saveMember = (set: Partial<typeof member.$inferInsert>) =>
    savingLookup(resets, (tx) => tx.update(member).set(set).where(eq(member.did, did)));
  for (let i = 0; i < subjects.length; i += QUERY_BATCH) {
    const batch = subjects.slice(i, i + QUERY_BATCH);
    const [{ start }] = (await db.execute<{ start: string | Date }>(sql`SELECT now() AS start`)).rows;
    let labels: Label[];
    try {
      labels = await queryLabels(batch, deadline);
    } catch (err) {
      if (err instanceof LookupDeadline) return false;
      throw err;
    }
    const current = new Set(labels.filter((l) => !l.neg).map(labelKey));
    const removed = await savingLookup(resets, async (tx) => {
      const saved = await saveLabels(tx, labels);
      // Saved before this lookup and not returned by it: no longer active.
      const stale = await tx
        .select({ uri: moderationLabel.uri, val: moderationLabel.val, cid: moderationLabel.cid })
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
        if (current.has(labelKey(s))) continue;
        await tx
          .update(moderationLabel)
          .set({ neg: true, receivedAt: sql`now()` })
          .where(
            and(
              eq(moderationLabel.src, BSKY_MODERATION_DID),
              eq(moderationLabel.uri, s.uri),
              eq(moderationLabel.val, s.val),
              sql`${moderationLabel.cid} IS NOT DISTINCT FROM ${s.cid}`,
              lt(moderationLabel.receivedAt, new Date(start)),
            ),
          );
      }
      return saved.removed;
    });
    for (const uri of removed) await dropCachedImages(uri);
    await saveMember({ labelsLookupAfter: batch[batch.length - 1] });
  }
  await saveMember({ labelsCheckedAt: new Date(), labelsLookupAfter: null, labelsLookedUp: true });
  return true;
}

type Subject = {
  did: string;
  postUri?: string | null;
  /** The version of the post the photo points at, so a label on another version doesn't apply. */
  postCid?: string | null;
  recordUri?: string | null;
  recordCid?: string | null;
};

/** Live labels for subjects foto-log doesn't keep labels on, cached briefly. */
const liveCache = new TtlCache<string, ActiveLabel[]>(5 * 60_000, 5_000);

/**
 * Current labels on subjects of accounts whose labels foto-log hasn't
 * saved: non-members whose fotolog pages are read straight from their PDS,
 * and members whose first lookup hasn't finished. Asked of Bluesky's
 * labeler when a page shows them; throws if it can't be reached.
 */
async function liveLabels(subjects: string[]): Promise<ActiveLabel[]> {
  if (subjects.length === 0) return [];
  const db = await getDb();
  const dids = [...new Set(subjects.map((u) => labelSubject(u)?.did).filter((d): d is string => !!d))];
  const checked = new Set(
    (
      await db
        .select({ did: member.did })
        .from(member)
        .where(and(inArray(member.did, dids), isNotNull(member.labelsCheckedAt)))
    ).map((m) => m.did),
  );
  const out: ActiveLabel[] = [];
  const ask: string[] = [];
  for (const u of subjects) {
    const did = labelSubject(u)?.did;
    if (!did || checked.has(did)) continue;
    const hit = liveCache.get(u);
    if (hit) out.push(...hit.value);
    else ask.push(u);
  }
  const now = Date.now();
  for (let i = 0; i < ask.length; i += QUERY_BATCH) {
    const batch = ask.slice(i, i + QUERY_BATCH);
    const found = new Map<string, Label>();
    // Newest per subject, value and version, negations included.
    for (const l of await queryLabels(batch, now + 10_000)) {
      const key = labelKey(l);
      const prev = found.get(key);
      if (!prev || prev.cts <= l.cts) found.set(key, l);
    }
    const active = [...found.values()].filter((l) => !l.neg && (!l.exp || l.exp.getTime() > now));
    for (const u of batch) {
      const mine = active.filter((l) => l.uri === u).map((l) => ({ uri: l.uri, val: l.val, cid: l.cid }));
      liveCache.set(u, mine);
      out.push(...mine);
    }
  }
  return out;
}

/** The active labels and overrides on these subjects; with `live`, asking Bluesky about accounts not looked up yet. */
async function labelsAndOverrides(subjects: string[], opts: { live: boolean }) {
  const db = await getDb();
  const [labels, overrides, live] = await Promise.all([
    db
      .select({ uri: moderationLabel.uri, val: moderationLabel.val, cid: moderationLabel.cid })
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
    opts.live ? liveLabels(subjects) : [],
  ]);
  return {
    labels: [...labels, ...live],
    overrides: new Map(overrides.map((o) => [o.subject, o.action as OverrideAction])),
  };
}

function pick(
  labels: ActiveLabel[],
  overrides: Map<string, OverrideAction>,
  uris: string[],
  currentCids: ReadonlyMap<string, string | null | undefined> = new Map(),
): Moderation {
  const set = new Set(uris);
  return moderationFor(
    labels.filter((l) => set.has(l.uri)),
    new Map([...overrides].filter(([s]) => set.has(s))),
    currentCids,
  );
}

/** What to do with an account's whole fotolog. Cached per request; throws if it can't be checked. */
export const accountModeration = cache(async (did: string): Promise<Moderation> => {
  const { labels, overrides } = await labelsAndOverrides([did], { live: true });
  const m = pick(labels, overrides, [did]);
  // Only removal applies to a whole fotolog; a covering label on the account covers each photo instead.
  return m.action === "hide" ? m : { action: "none", values: m.values };
});

/**
 * What to do with each photo, keyed by `recordUri ?? postUri`, given its
 * post's labels, its record's labels and its account's. A post in another
 * account's repo isn't the photo's own (photo_index and flagged_photo don't
 * follow it either), so its labels don't count. A label on one version of
 * the record or post doesn't apply to another. Throws if it can't be
 * checked, so a page never shows a photo whose labels it couldn't read.
 */
export async function photosModeration(subjects: Subject[]): Promise<Map<string, Moderation>> {
  const out = new Map<string, Moderation>();
  if (subjects.length === 0) return out;
  const own = (s: Subject) => {
    const post = s.postUri && labelSubject(s.postUri)?.did === s.did ? s.postUri : null;
    return { post, uris: [s.did, post, s.recordUri].filter((u): u is string => !!u) };
  };
  const { labels, overrides } = await labelsAndOverrides([...new Set(subjects.flatMap((s) => own(s).uris))], { live: true });
  for (const s of subjects) {
    const { post, uris } = own(s);
    const cids = new Map<string, string | null | undefined>();
    if (post) cids.set(post, s.postCid);
    if (s.recordUri) cids.set(s.recordUri, s.recordCid);
    out.set(s.recordUri ?? s.postUri ?? s.did, pick(labels, overrides, uris, cids));
  }
  return out;
}

/**
 * What to do with each guestbook entry, by its post URI: the labels the
 * AppView sent with it (`appViewLabels`) and with its author
 * (`authorLabels`), plus foto-log's saved labels on the entry (this version
 * of it, `cid`) and its author, with admin overrides applied to all of them.
 * Throws if it can't be checked.
 */
export async function entriesModeration(
  entries: { uri: string; cid: string; did: string; appViewLabels?: string[]; authorLabels?: string[] }[],
): Promise<Map<string, Moderation>> {
  const out = new Map<string, Moderation>();
  if (entries.length === 0) return out;
  // Entries carry the AppView's labels, so there's no need to ask the labeler about each author.
  const { labels, overrides } = await labelsAndOverrides([...new Set(entries.flatMap((e) => [e.uri, e.did]))], {
    live: false,
  });
  for (const e of entries) {
    const fromAppView = [
      ...(e.appViewLabels ?? []).map((val) => ({ uri: e.uri, val })),
      ...(e.authorLabels ?? []).map((val) => ({ uri: e.did, val })),
    ];
    out.set(e.uri, pick([...labels, ...fromAppView], overrides, [e.uri, e.did], new Map([[e.uri, e.cid]])));
  }
  return out;
}

/**
 * Whether the image proxy must refuse an image. For a member whose labels
 * were never looked up, asks Bluesky's labeler about the account and the
 * photos using the image; throws if it can't.
 */
export async function isImageBlocked(did: string, cid: string): Promise<boolean> {
  if (await isRemovedImage(did, cid)) return true;
  const db = await getDb();
  const [row] = await db.select({ lookedUp: member.labelsLookedUp }).from(member).where(eq(member.did, did)).limit(1);
  if (!row || row.lookedUp) return false;
  const photos = await db
    .select({ rkey: photoIndex.rkey, cid: photoIndex.cid, postRkey: photoIndex.postRkey, postCid: photoIndex.postCid })
    .from(photoIndex)
    .where(and(eq(photoIndex.did, did), eq(photoIndex.imageCid, cid)));
  // The account on its own too, for images that aren't photos.
  const moderation = await photosModeration([
    { did },
    ...photos.map((p) => ({
      did,
      recordUri: `at://${did}/${PHOTO_COLLECTION}/${p.rkey}`,
      recordCid: p.cid,
      postUri: p.postRkey ? `at://${did}/app.bsky.feed.post/${p.postRkey}` : null,
      postCid: p.postCid,
    })),
  ]);
  return [...moderation.values()].some((m) => m.action === "hide");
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
  // Following labels again can remove what Show anyway let the CDN cache.
  await dropCachedImages(subject);
}

export type ModeratedSubject = {
  subject: string;
  did: string;
  handle: string | null;
  /** The photo's record key, for a label on a photo's post or record. */
  photoRkey: string | null;
  /** Active label values. */
  values: string[];
  /** The active labels, with the version each is about, if it names one. */
  labels: ActiveLabel[];
  /** The version foto-log shows now, for a photo's record or post. */
  currentCid: string | null;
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
        array_agg(DISTINCT val ORDER BY val) AS vals,
        json_agg(json_build_object('uri', uri, 'val', val, 'cid', cid)) AS labels, max(cts) AS newest
      FROM ${moderationLabel}
      WHERE NOT neg AND (exp IS NULL OR exp > now())
      GROUP BY uri, subject_did, collection, rkey
    ), subjects AS (
      SELECT subject, did, collection, rkey, vals, labels, newest FROM labeled
      UNION ALL
      SELECT o.subject,
        CASE WHEN o.subject LIKE 'did:%' THEN o.subject ELSE split_part(o.subject, '/', 3) END,
        NULLIF(split_part(o.subject, '/', 4), ''), NULLIF(split_part(o.subject, '/', 5), ''), NULL, NULL, NULL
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
      labels: ActiveLabel[] | null;
      current_cid: string | null;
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
        CASE WHEN s.collection = ${PHOTO_COLLECTION} THEN (
               SELECT p.cid FROM ${photoIndex} p WHERE p.did = s.did AND p.rkey = s.rkey)
             WHEN s.collection = 'app.bsky.feed.post' THEN (
               SELECT p.post_cid FROM ${photoIndex} p WHERE p.did = s.did AND p.post_rkey = s.rkey LIMIT 1)
        END AS current_cid,
        s.vals, s.labels, s.newest,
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
      labels: r.labels ?? [],
      currentCid: r.current_cid,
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
