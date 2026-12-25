
/** Default number of entries a photo's guestbook takes before it closes. */
export const DEFAULT_GUESTBOOK_CAP = 100;
/** Bluesky's limit on post text. */
export const MAX_ENTRY_GRAPHEMES = 300;
/**
 * How deep replies to guestbook entries are read and shown: 1 is the
 * entries themselves, 2 replies to them, and so on. Deeper replies stay
 * on Bluesky.
 */
export const MAX_REPLY_DEPTH = 6;

export type GuestbookEntry = {
  uri: string;
  cid: string;
  author: {
    did: string;
    handle: string;
    displayName: string | null;
    avatar: string | null;
    /** Their Fotolog name when it's their primary name; added when a page shows the entry. */
    name?: string | null;
  };
  text: string;
  facets: unknown[] | undefined;
  createdAt: string;
  /** The entry this replies to, for a threaded reply; absent for an entry itself. */
  parentUri?: string;
  /** Threaded replies to this entry, oldest first. */
  replies: GuestbookEntry[];
  /** Moderation label values the AppView sent with the entry; the page decides what they do (lib/member-page-data.ts). */
  labels?: string[];
  /** The same for labels on the author's account. */
  authorLabels?: string[];
  /** Set by the page: a moderation label covers the entry until the reader chooses to see it. */
  covered?: boolean;
};

export type Guestbook = {
  /** Direct replies to the photo's post, each with its threaded replies. */
  entries: GuestbookEntry[];
  /** Entries and threaded replies, which count together toward the cap. */
  count: number;
  /** True once a threadgate allows nobody to reply, or the cap is reached. */
  closed: boolean;
  /** True when the post's threadgate allows nobody to reply. */
  gated: boolean;
  /** Who the post's threadgate lets reply. */
  who: WhoCanSign;
};

/**
 * Who may sign a guestbook, from the photo post's threadgate. "custom" is
 * any other mix of rules, such as mentions or lists set in a Bluesky app.
 */
export type WhoCanSign = "everyone" | "nobody" | "followers" | "following" | "followers+following" | "custom";
export const WHO_CAN_SIGN_CHOICES = ["everyone", "nobody", "followers", "following", "followers+following"] as const;
export type WhoCanSignChoice = (typeof WHO_CAN_SIGN_CHOICES)[number];

export const FOLLOWER_RULE = "app.bsky.feed.threadgate#followerRule";
export const FOLLOWING_RULE = "app.bsky.feed.threadgate#followingRule";

/** How each setting reads in "Who can comment: …". */
export const WHO_CAN_SIGN_LABELS: Record<WhoCanSign, string> = {
  everyone: "Everyone",
  nobody: "Nobody",
  followers: "Followers",
  following: "People I follow",
  "followers+following": "Followers & people I follow",
  custom: "Set in Bluesky",
};

/** Reads a threadgate's `allow` list. No list means everyone may reply. */
export function whoCanSign(allow: unknown): WhoCanSign {
  if (allow === undefined || allow === null) return "everyone";
  if (!Array.isArray(allow)) return "custom";
  if (allow.length === 0) return "nobody";
  const types = new Set(allow.map((r) => (isObj(r) ? r.$type : null)));
  if (types.size !== allow.length) return "custom";
  const followers = types.delete(FOLLOWER_RULE);
  const following = types.delete(FOLLOWING_RULE);
  if (types.size > 0) return "custom";
  return followers && following ? "followers+following" : followers ? "followers" : "following";
}

/** The threadgate `allow` list for a choice; undefined means everyone. */
export function allowRules(who: WhoCanSignChoice): { $type: string }[] | undefined {
  switch (who) {
    case "everyone":
      return undefined;
    case "nobody":
      return [];
    case "followers":
      return [{ $type: FOLLOWER_RULE }];
    case "following":
      return [{ $type: FOLLOWING_RULE }];
    case "followers+following":
      return [{ $type: FOLLOWER_RULE }, { $type: FOLLOWING_RULE }];
  }
}

/** What the AppView says about a thread, before the cap is applied. */
export type ThreadReplies = {
  entries: GuestbookEntry[];
  gated: boolean;
  who: WhoCanSign;
  /** Replies the owner hid, so entries signed here aren't shown again. */
  hidden: string[];
};

/** Labels that mean a post shouldn't be shown at all. */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;
const str = (v: unknown) => (typeof v === "string" ? v : null);

/**
 * Turns an app.bsky.feed.getPostThread response into guestbook entries:
 * direct replies to the photo's post, oldest first, each with its threaded
 * replies down to MAX_REPLY_DEPTH. Replies the owner hid, blocked or
 * deleted ones, and posts labeled to be hidden are left out, along with
 * the replies under them.
 */
export function parseThreadReplies(body: unknown): ThreadReplies {
  const thread = isObj(body) && isObj(body.thread) ? body.thread : null;
  if (!thread || thread.$type !== "app.bsky.feed.defs#threadViewPost") {
    return { entries: [], gated: false, who: "everyone", hidden: [] };
  }
  // The threadgate view is part of the root post's view.
  const gateView = isObj(thread.post) && isObj(thread.post.threadgate) ? thread.post.threadgate : null;
  const gate = gateView && isObj(gateView.record) ? gateView.record : null;
  const hidden = new Set(Array.isArray(gate?.hiddenReplies) ? gate.hiddenReplies.filter((u): u is string => typeof u === "string") : []);
  const who = gate ? whoCanSign(gate.allow) : "everyone";
  const gated = who === "nobody";

  const entries = parseReplies(thread.replies, hidden, 1);
  return { entries, gated, who, hidden: [...hidden] };
}

/** Parses one level of a thread's replies, and the levels under it down to MAX_REPLY_DEPTH. */
function parseReplies(replies: unknown, hidden: Set<string>, depth: number, parentUri?: string): GuestbookEntry[] {
  if (!Array.isArray(replies) || depth > MAX_REPLY_DEPTH) return [];
  const entries: GuestbookEntry[] = [];
  for (const reply of replies) {
    if (!isObj(reply) || reply.$type !== "app.bsky.feed.defs#threadViewPost" || !isObj(reply.post)) continue;
    const post = reply.post;
    const uri = str(post.uri);
    const cid = str(post.cid);
    if (!uri || !cid || hidden.has(uri)) continue;
    const author = isObj(post.author) ? post.author : {};
    const record = isObj(post.record) ? post.record : {};
    const did = str(author.did);
    const handle = str(author.handle);
    if (!did || !handle) continue;
    const labels = labelValues(post.labels);
    // Labels on their profile record come along too; only the account's count.
    const authorLabels = labelValues(author.labels, did);
    entries.push({
      uri,
      cid,
      author: {
        did,
        handle,
        displayName: str(author.displayName) || null,
        avatar: str(author.avatar)?.startsWith("https://cdn.bsky.app/") ? str(author.avatar) : null,
      },
      text: str(record.text) ?? "",
      facets: Array.isArray(record.facets) ? record.facets : undefined,
      createdAt: str(record.createdAt) ?? str(post.indexedAt) ?? "",
      ...(parentUri ? { parentUri } : {}),
      replies: parseReplies(reply.replies, hidden, depth + 1, uri),
      ...(labels.length > 0 ? { labels } : {}),
      ...(authorLabels.length > 0 ? { authorLabels } : {}),
    });
  }
  return sortEntries(entries);
}

/** The values of the labels on an AppView view, only those about `subject` if given. */
function labelValues(labels: unknown, subject?: string): string[] {
  return (Array.isArray(labels) ? labels : [])
    .filter(isObj)
    .filter((l) => l.neg !== true && (subject === undefined || l.uri === subject))
    .map((l) => str(l.val))
    .filter((v): v is string => !!v);
}

function sortEntries(entries: GuestbookEntry[]): GuestbookEntry[] {
  return entries.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.uri.localeCompare(b.uri));
}

/** Every entry in a tree of entries, replies included. */
export function* allEntries(entries: GuestbookEntry[]): Generator<GuestbookEntry> {
  for (const e of entries) {
    yield e;
    yield* allEntries(e.replies);
  }
}

/** Finds an entry or threaded reply by URI, with its depth (1 for an entry itself). */
export function findEntry(
  entries: GuestbookEntry[],
  uri: string,
  depth = 1,
): { entry: GuestbookEntry; depth: number } | null {
  for (const e of entries) {
    if (e.uri === uri) return { entry: e, depth };
    const found = findEntry(e.replies, uri, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Adds pending threaded replies under their parents, without changing `entries`, which may be cached. */
function addPendingReplies(entries: GuestbookEntry[], pending: GuestbookEntry[]): GuestbookEntry[] {
  return entries.map((e) => {
    const mine = pending.filter((p) => p.parentUri === e.uri).map((p) => ({ ...p, replies: [] }));
    const replies = addPendingReplies([...e.replies, ...mine], pending);
    const changed = mine.length > 0 || replies.some((r, i) => r !== e.replies[i]);
    return changed ? { ...e, replies: sortEntries(replies) } : e;
  });
}

/**
 * The guestbook to show: the AppView's replies plus any signed from this
 * site that it hasn't indexed yet, oldest first. Entries and threaded
 * replies together count toward `cap`. Pending threaded replies go under
 * their parent, or are dropped if it's gone.
 */
export function buildGuestbook(
  thread: ThreadReplies,
  pending: GuestbookEntry[] = [],
  cap = DEFAULT_GUESTBOOK_CAP,
): Guestbook {
  const seen = new Set([...Array.from(allEntries(thread.entries), (e) => e.uri), ...thread.hidden]);
  const fresh = pending.filter((e) => !seen.has(e.uri));
  const top = fresh.filter((e) => !e.parentUri).map((e) => ({ ...e, replies: [] }));
  const entries = addPendingReplies(
    sortEntries([...thread.entries, ...top]),
    fresh.filter((e) => e.parentUri),
  );
  // A few replies may slip in past the cap before the threadgate lands;
  // they're shown too.
  const count = Array.from(allEntries(entries)).length;
  return {
    entries,
    count,
    closed: thread.gated || count >= cap,
    gated: thread.gated,
    who: thread.who,
  };
}

/** Parses a getPostThread response straight into a guestbook. */
export function parseGuestbook(body: unknown, cap = DEFAULT_GUESTBOOK_CAP): Guestbook {
  return buildGuestbook(parseThreadReplies(body), [], cap);
}

/**
 * Applies a threadgate we just wrote to what the AppView returned, since it
 * takes a moment to index the change.
 */
export function applyGate(thread: ThreadReplies, gate: { allow?: unknown; hiddenReplies?: string[] }): ThreadReplies {
  const hidden = gate.hiddenReplies ?? [];
  const who = whoCanSign(gate.allow);
  const unhidden = (entries: GuestbookEntry[]): GuestbookEntry[] =>
    entries.filter((e) => !hidden.includes(e.uri)).map((e) => ({ ...e, replies: unhidden(e.replies) }));
  return {
    entries: unhidden(thread.entries),
    gated: who === "nobody",
    who,
    hidden,
  };
}

/** An empty guestbook, for photos whose post can't be read. */
export const EMPTY_GUESTBOOK: Guestbook = { entries: [], count: 0, closed: false, gated: false, who: "everyone" };

/** Splits an AT URI for a post into its repo DID and record key. */
export function parsePostUri(uri: string): { did: string; rkey: string } | null {
  const m = /^at:\/\/(did:[^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri);
  return m ? { did: m[1], rkey: m[2] } : null;
}
