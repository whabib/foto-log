/**
 * Moderation labels (issue #8): which labels foto-log acts on, and how.
 *
 * Labels come from Bluesky's moderation service (a "labeler"). Each one
 * names a subject, either an account (a DID) or a record (an at:// URI,
 * usually a photo's Bluesky post), and a value such as "porn" or "!hide".
 * Bluesky publishes its definitions with app.bsky.labeler.getServices.
 */

/** Bluesky's moderation service (moderation.bsky.app). */
export const BSKY_MODERATION_DID = "did:plc:ar7c4by46qjdydhdevvrndac";
/** Where it serves its labels, from its DID document's #atproto_labeler service. */
export const BSKY_MODERATION_URL = "https://mod.bsky.app";

/** Labels that remove content: an account's whole fotolog, or one photo or guestbook entry. */
export const HIDE_VALUES = ["!hide", "!takedown", "!suspend"] as const;
/**
 * Labels Bluesky shows as a note without covering anything (its
 * definitions say `blurs: "none"`, or they're informational), so foto-log
 * doesn't cover the photo for them either.
 */
export const IGNORED_VALUES = ["!no-promote", "!no-unauthenticated", "impersonation", "rumor"] as const;

const hideValues = new Set<string>(HIDE_VALUES);
const ignoredValues = new Set<string>(IGNORED_VALUES);

/** What a page does with content: show it, cover it until the viewer chooses to see it, or remove it. */
export type ModerationAction = "none" | "blur" | "hide";

/** What an admin decided: show despite the labels, or hide without one. */
export type OverrideAction = "show" | "hide";

/** An active label on a subject; with `cid`, only on that version of the record. */
export type ActiveLabel = { uri: string; val: string; cid?: string | null };

export type Moderation = {
  action: ModerationAction;
  /** The label values behind the action, for the admin page and the notice. */
  values: string[];
};

export const NO_MODERATION: Moderation = { action: "none", values: [] };

/** How one label value is handled. Anything not hidden or ignored covers the content, including values Bluesky adds later. */
export function actionForValue(val: string): ModerationAction {
  if (hideValues.has(val)) return "hide";
  if (ignoredValues.has(val)) return "none";
  return "blur";
}

const ORDER: Record<ModerationAction, number> = { none: 0, blur: 1, hide: 2 };

/**
 * The action for content given the active labels on it (and on its
 * account), and any admin overrides keyed by label subject. An override to
 * show drops that subject's labels; an override to hide hides. A label for
 * one version of a record (its `cid`) doesn't apply when `currentCids` says
 * the record is now another version.
 */
export function moderationFor(
  labels: ActiveLabel[],
  overrides: ReadonlyMap<string, OverrideAction>,
  currentCids: ReadonlyMap<string, string | null | undefined> = new Map(),
): Moderation {
  let action: ModerationAction = "none";
  const values: string[] = [];
  for (const [, o] of overrides) if (o === "hide") action = "hide";
  for (const label of labels) {
    if (overrides.get(label.uri) === "show") continue;
    const current = currentCids.get(label.uri);
    if (label.cid && current && label.cid !== current) continue;
    const a = actionForValue(label.val);
    if (a === "none") continue;
    if (!values.includes(label.val)) values.push(label.val);
    if (ORDER[a] > ORDER[action]) action = a;
  }
  return { action, values };
}

/** Words for a cover or notice: "adult content", "graphic content", or a general reason. */
export function reasonFor(values: string[]): string {
  const v = new Set(values);
  if (["porn", "sexual", "nudity", "sexual-figurative"].some((x) => v.has(x))) return "adult content";
  if (["graphic-media", "gore", "self-harm"].some((x) => v.has(x))) return "graphic content";
  if (["spam", "scam", "engagement-farming", "inauthentic", "unsafe-link", "security"].some((x) => v.has(x))) {
    return "spam or a scam";
  }
  return "sensitive content";
}

/** A label as the labeler sends it, before checks. */
export type RawLabel = {
  src?: unknown;
  uri?: unknown;
  cid?: unknown;
  val?: unknown;
  neg?: unknown;
  cts?: unknown;
  exp?: unknown;
};

/** A checked label, with its subject split into the account and, for a record, its collection and key. */
export type Label = {
  src: string;
  uri: string;
  /** The record version the label is about, if the labeler named one. */
  cid: string | null;
  val: string;
  neg: boolean;
  cts: Date;
  exp: Date | null;
  subjectDid: string;
  collection: string | null;
  rkey: string | null;
};

const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]+$/;
const AT_URI = /^at:\/\/(did:[a-z]+:[A-Za-z0-9._:%-]+)\/([a-zA-Z0-9.-]+)\/([A-Za-z0-9._:~-]{1,512})$/;

/** Splits a label's subject into its account and record, or null if it isn't an account or a record. */
export function labelSubject(uri: string): { did: string; collection: string | null; rkey: string | null } | null {
  if (DID.test(uri)) return { did: uri, collection: null, rkey: null };
  const m = AT_URI.exec(uri);
  return m ? { did: m[1], collection: m[2], rkey: m[3] } : null;
}

function date(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Checks a label from the stream or queryLabels; null if it's malformed or not from `src`. */
export function parseLabel(raw: RawLabel, src = BSKY_MODERATION_DID): Label | null {
  if (raw.src !== src || typeof raw.uri !== "string" || typeof raw.val !== "string") return null;
  if (!/^!?[a-z0-9-]{1,128}$/.test(raw.val)) return null;
  const subject = labelSubject(raw.uri);
  const cts = date(raw.cts);
  if (!subject || !cts) return null;
  return {
    src,
    uri: raw.uri,
    cid: typeof raw.cid === "string" && /^[a-z0-9]{8,128}$/.test(raw.cid) ? raw.cid : null,
    val: raw.val,
    neg: raw.neg === true,
    cts,
    exp: date(raw.exp),
    subjectDid: subject.did,
    collection: subject.collection,
    rkey: subject.rkey,
  };
}

/** One frame of com.atproto.label.subscribeLabels, decoded. */
export type LabelFrame =
  | { kind: "labels"; seq: number; labels: RawLabel[] }
  | { kind: "info"; name: string; message: string | null }
  | { kind: "error"; error: string; message: string | null }
  | { kind: "other" };

/**
 * Decodes a subscribeLabels frame: a CBOR header ({op, t}) followed by a
 * CBOR body. `decodeFirst` is cborg's, passed in so this file stays free of
 * the dependency for the browser.
 */
export function parseLabelFrame(
  bytes: Uint8Array,
  decodeFirst: (data: Uint8Array) => [unknown, Uint8Array],
): LabelFrame {
  const [header, rest] = decodeFirst(bytes);
  const [body] = rest.length > 0 ? decodeFirst(rest) : [null];
  const h = (header ?? {}) as { op?: unknown; t?: unknown };
  const b = (body ?? {}) as Record<string, unknown>;
  if (h.op === -1) {
    return { kind: "error", error: String(b.error ?? "Unknown"), message: typeof b.message === "string" ? b.message : null };
  }
  if (h.op === 1 && h.t === "#labels" && Number.isSafeInteger(b.seq) && Array.isArray(b.labels)) {
    return { kind: "labels", seq: b.seq as number, labels: b.labels as RawLabel[] };
  }
  if (h.op === 1 && h.t === "#info") {
    return { kind: "info", name: String(b.name ?? ""), message: typeof b.message === "string" ? b.message : null };
  }
  return { kind: "other" };
}
