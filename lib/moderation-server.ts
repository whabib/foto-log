import "server-only";
import { decodeFirst } from "cborg";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { cache } from "react";
import { getDb } from "@/lib/db";
import { appState, member, moderationLabel, moderationOverride, photoIndex } from "@/lib/db/schema";
import {
  type ActiveLabel,
  BSKY_MODERATION_DID,
  BSKY_MODERATION_URL,
  type Label,
  type Moderation,
  moderationFor,
  type OverrideAction,
  parseLabel,
  parseLabelFrame,
  type RawLabel,
} from "@/lib/moderation";
import { log } from "@/lib/log";

const CURSOR_KEY = "label_cursor";
/** How long one catch-up may read the label stream. */
const CATCH_UP_MS = 20_000;
/** Stop when the stream has been quiet this long: it has sent what it had. */
const IDLE_MS = 3_000;
/** Subjects per queryLabels request when backfilling. */
const QUERY_BATCH = 25;

const decode = (data: Uint8Array) => decodeFirst(data) as [unknown, Uint8Array];

/**
 * Saves labels that are about foto-log members: a negation deletes the
 * label, anything else adds or replaces it. Labels about anyone else are
 * dropped. Returns how many were saved or deleted.
 */
export async function applyLabels(labels: Label[], members?: Set<string>): Promise<number> {
  if (labels.length === 0) return 0;
  const db = await getDb();
  const known =
    members ??
    new Set(
      (
        await db
          .select({ did: member.did })
          .from(member)
          .where(inArray(member.did, [...new Set(labels.map((l) => l.subjectDid))]))
      ).map((m) => m.did),
    );
  let applied = 0;
  for (const l of labels) {
    if (!known.has(l.subjectDid)) continue;
    const key = and(eq(moderationLabel.src, l.src), eq(moderationLabel.uri, l.uri), eq(moderationLabel.val, l.val));
    if (l.neg) {
      await db.delete(moderationLabel).where(key);
    } else {
      const values = {
        src: l.src,
        uri: l.uri,
        val: l.val,
        subjectDid: l.subjectDid,
        collection: l.collection,
        rkey: l.rkey,
        cts: l.cts,
        exp: l.exp,
        receivedAt: new Date(),
      };
      // An older label (a replay) doesn't replace a newer one.
      await db
        .insert(moderationLabel)
        .values(values)
        .onConflictDoUpdate({
          target: [moderationLabel.src, moderationLabel.uri, moderationLabel.val],
          set: { cts: values.cts, exp: values.exp, receivedAt: values.receivedAt },
          setWhere: sql`${moderationLabel.cts} <= ${values.cts}`,
        });
    }
    applied++;
  }
  return applied;
}

async function readCursor(): Promise<number | null> {
  const db = await getDb();
  const [row] = await db.select().from(appState).where(eq(appState.key, CURSOR_KEY)).limit(1);
  const n = row ? Number(row.value) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

async function writeCursor(seq: number): Promise<void> {
  const db = await getDb();
  const value = String(seq);
  await db
    .insert(appState)
    .values({ key: CURSOR_KEY, value })
    .onConflictDoUpdate({ target: appState.key, set: { value, updatedAt: new Date() } });
}

export type LabelCatchUp = {
  frames: number;
  applied: number;
  cursor: number | null;
  stoppedBy: "quiet" | "time" | "error";
  /** True when this was the first run, which backfilled labels for every member instead of replaying the stream. */
  backfilled: boolean;
};

/**
 * Reads Bluesky's moderation labels since the saved cursor and saves those
 * about members, then saves the new cursor. The first run has no cursor:
 * it looks up existing labels for every member and their photos with
 * queryLabels, then starts the stream from now. Labels are applied in
 * order, and the cursor only moves past labels that were saved.
 */
export async function catchUpLabels(): Promise<LabelCatchUp> {
  const saved = await readCursor();
  const db = await getDb();
  const members = new Set((await db.select({ did: member.did }).from(member)).map((m) => m.did));
  let applied = 0;
  let backfilled = false;
  if (saved === null) {
    applied += await backfillLabels([...members]);
    backfilled = true;
  }
  const url = new URL("/xrpc/com.atproto.label.subscribeLabels", BSKY_MODERATION_URL.replace(/^http/, "ws"));
  if (saved !== null) url.searchParams.set("cursor", String(saved));

  let frames = 0;
  let cursor = saved;
  let queue = Promise.resolve();
  let failed = false;
  const stoppedBy = await new Promise<LabelCatchUp["stoppedBy"]>((resolve) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = (why: LabelCatchUp["stoppedBy"]) => {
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
    const deadline = setTimeout(() => finish("time"), CATCH_UP_MS);
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => finish("quiet"), IDLE_MS);
    };
    resetIdle();
    ws.onmessage = (event) => {
      resetIdle();
      let frame;
      try {
        frame = parseLabelFrame(new Uint8Array(event.data as ArrayBuffer), decode);
      } catch (err) {
        log.warn("Couldn't decode a label frame", { err });
        return;
      }
      if (frame.kind === "error") {
        log.warn("The label stream sent an error", { error: frame.error, message: frame.message });
        finish("error");
        return;
      }
      if (frame.kind === "info") {
        // OutdatedCursor: the stream restarts from its oldest label, which is fine.
        log.info("The label stream sent a notice", { name: frame.name, message: frame.message });
        return;
      }
      if (frame.kind !== "labels") return;
      frames++;
      const { seq } = frame;
      const labels = frame.labels.map((l) => parseLabel(l)).filter((l): l is Label => l !== null);
      queue = queue.then(async () => {
        if (failed) return;
        try {
          applied += await applyLabels(labels, members);
          cursor = seq;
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
  if (cursor !== null && cursor !== saved) await writeCursor(cursor);
  // A first run that got no frame leaves the cursor unset, so the next run backfills again.
  return { frames, applied, cursor, stoppedBy: failed ? "error" : stoppedBy, backfilled };
}

/** The subjects to look up for some members: each account and each indexed photo's post. */
async function subjectsFor(dids: string[]): Promise<string[]> {
  if (dids.length === 0) return [];
  const db = await getDb();
  const posts = await db
    .select({ did: photoIndex.did, postRkey: photoIndex.postRkey })
    .from(photoIndex)
    .where(inArray(photoIndex.did, dids));
  return [
    ...dids,
    ...posts.filter((p) => p.postRkey).map((p) => `at://${p.did}/app.bsky.feed.post/${p.postRkey}`),
  ];
}

/**
 * Looks up current labels on some members' accounts and photo posts with
 * queryLabels (exact subjects: Bluesky's labeler doesn't take wildcards),
 * and saves them. For a first run, and for a member's first sign-in.
 */
export async function backfillLabels(dids: string[]): Promise<number> {
  const subjects = await subjectsFor(dids);
  const members = new Set(dids);
  let applied = 0;
  for (let i = 0; i < subjects.length; i += QUERY_BATCH) {
    const batch = subjects.slice(i, i + QUERY_BATCH);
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
      applied += await applyLabels(labels, members);
      cursor = body.cursor && body.labels?.length ? body.cursor : undefined;
    } while (cursor);
  }
  return applied;
}

/** Backfills one member's labels after they first sign in; failures are logged, and the stream covers new ones. */
export async function backfillMemberLabels(did: string): Promise<void> {
  try {
    await backfillLabels([did]);
  } catch (err) {
    log.warn("Couldn't look up a member's moderation labels", { did, err });
  }
}

type Subject = { did: string; postUri?: string | null; recordUri?: string | null };

/** The active labels and overrides on these subjects' accounts and records. */
async function labelsAndOverrides(subjects: string[]) {
  const db = await getDb();
  const [labels, overrides] = await Promise.all([
    db
      .select({ uri: moderationLabel.uri, val: moderationLabel.val })
      .from(moderationLabel)
      .where(
        and(
          inArray(moderationLabel.uri, subjects),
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

/** What to do with an account's whole fotolog. Cached per request. */
export const accountModeration = cache(async (did: string): Promise<Moderation> => {
  const { labels, overrides } = await labelsAndOverrides([did]);
  const m = pick(labels, overrides, [did]);
  // Only removal applies to a whole fotolog; a covering label on the account covers each photo instead.
  return m.action === "hide" ? m : { action: "none", values: m.values };
});

/**
 * What to do with each photo, keyed by `postUri ?? recordUri`, given its
 * post's labels, its record's labels and its account's.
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

/** What to do with each guestbook entry, by its post URI, from foto-log's saved labels and overrides. */
export async function entriesModeration(entries: { uri: string; did: string }[]): Promise<Map<string, Moderation>> {
  const out = new Map<string, Moderation>();
  if (entries.length === 0) return out;
  const { labels, overrides } = await labelsAndOverrides([...new Set(entries.flatMap((e) => [e.uri, e.did]))]);
  for (const e of entries) out.set(e.uri, pick(labels, overrides, [e.uri, e.did]));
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

/** Every labeled or overridden subject, newest first, for /admin/moderation. */
export async function moderatedSubjects(limit = 500): Promise<ModeratedSubject[]> {
  const db = await getDb();
  const { rows } = await db.execute<{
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
  }>(sql`
    WITH labeled AS (
      SELECT uri AS subject, subject_did AS did, collection, rkey,
        array_agg(val ORDER BY val) AS vals, max(cts) AS newest
      FROM ${moderationLabel}
      WHERE exp IS NULL OR exp > now()
      GROUP BY uri, subject_did, collection, rkey
    ), subjects AS (
      SELECT subject, did, collection, rkey, vals, newest FROM labeled
      UNION ALL
      SELECT o.subject,
        CASE WHEN o.subject LIKE 'did:%' THEN o.subject ELSE split_part(o.subject, '/', 3) END,
        NULLIF(split_part(o.subject, '/', 4), ''), NULLIF(split_part(o.subject, '/', 5), ''), NULL, NULL
      FROM ${moderationOverride} o
      WHERE NOT EXISTS (SELECT 1 FROM labeled l WHERE l.subject = o.subject)
    )
    SELECT s.subject, s.did, m.handle,
      CASE WHEN s.collection = 'com.foto-log.photo' THEN s.rkey
           WHEN s.collection = 'app.bsky.feed.post' THEN (
             SELECT p.rkey FROM ${photoIndex} p WHERE p.did = s.did AND p.post_rkey = s.rkey LIMIT 1)
      END AS photo_rkey,
      s.vals, s.newest,
      o.action AS o_action, o.by AS o_by, bm.handle AS o_by_handle, o.note AS o_note, o.at AS o_at
    FROM subjects s
    LEFT JOIN ${member} m ON m.did = s.did
    LEFT JOIN ${moderationOverride} o ON o.subject = s.subject
    LEFT JOIN ${member} bm ON bm.did = o.by
    ORDER BY GREATEST(s.newest, o.at) DESC NULLS LAST
    LIMIT ${limit}`);
  return rows.map((r) => ({
    subject: r.subject,
    did: r.did,
    handle: r.handle,
    photoRkey: r.photo_rkey,
    values: r.vals ?? [],
    newest: r.newest ? new Date(r.newest) : null,
    override:
      r.o_action && r.o_by && r.o_at
        ? { action: r.o_action as OverrideAction, by: r.o_by, byHandle: r.o_by_handle, note: r.o_note, at: new Date(r.o_at) }
        : null,
  }));
}

/** How many labels are saved, for the admin page's heading. */
export async function labelCount(): Promise<number> {
  const db = await getDb();
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(moderationLabel);
  return row?.n ?? 0;
}

