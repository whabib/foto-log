import { isValidRecordKey } from "@atproto/syntax";
import { PHOTO_COLLECTION } from "@/lib/photo-record";
import { parseActorParam } from "@/lib/photos/urls";

/** What an admin asked to hide. `actor` is a DID, a handle or a Fotolog name, still to be resolved. */
export type HideTarget =
  | { kind: "account"; actor: string }
  | { kind: "record"; actor: string; collection: string; rkey: string; /** Pasted as a photo page's link, so it should be a photo that exists. */ photoLink: boolean };

const HOSTS = new Set(["foto-log.com", "www.foto-log.com"]);
const POST_COLLECTION = "app.bsky.feed.post";

/**
 * Reads what an admin typed or pasted into the Hide form: a fotolog's or
 * photo's link on foto-log.com, a post's link on bsky.app, an at:// address,
 * or an account's @name, handle or DID. Null for anything else, including
 * links to a fotolog's other pages (/@name/friends), so that pasting one
 * doesn't hide the whole fotolog.
 */
export function parseHideTarget(input: string): HideTarget | null {
  const text = input.trim();

  const at = /^at:\/\/([^/?#\s]+)(?:\/([a-z][a-z0-9.-]+)\/([^/?#\s]+))?\/?$/i.exec(text);
  if (at) {
    const actor = parseActor(at[1]);
    if (!actor) return null;
    if (!at[2]) return { kind: "account", actor };
    return isValidRecordKey(at[3]) ? { kind: "record", actor, collection: at[2], rkey: at[3], photoLink: false } : null;
  }

  // Links are often copied without https://.
  if (/^https?:\/\//i.test(text) || /^(www\.)?(foto-log\.com|bsky\.app)\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      return null;
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (HOSTS.has(url.hostname)) return fotologTarget(parts);
    if (url.hostname === "bsky.app" || url.hostname === "www.bsky.app") return blueskyTarget(parts);
    return null;
  }

  // An account. Fotolog names count with or without the @ here.
  const actor = parseActor(text) ?? parseActor(`@${text}`);
  return actor ? { kind: "account", actor } : null;
}

/** An account as typed, not from a link: a did:web can hold a percent escape of its own, which parseActorParam would decode. */
function parseActor(text: string): string | null {
  return parseActorParam(encodeURIComponent(text));
}

/** /@name, or /@name/2026-12-21 (a day's first photo) or /@name/2026-12-21-02. */
function fotologTarget(parts: string[]): HideTarget | null {
  const actor = parts[0] ? parseActorParam(parts[0]) : null;
  if (!actor) return null;
  if (parts.length === 1) return { kind: "account", actor };
  const day = parts.length === 2 ? /^(\d{4}-\d{2}-\d{2})(-\d{2})?$/.exec(parts[1]) : null;
  return day ? { kind: "record", actor, collection: PHOTO_COLLECTION, rkey: `${day[1]}${day[2] ?? "-01"}`, photoLink: true } : null;
}

/** /profile/name, or /profile/name/post/rkey. */
function blueskyTarget(parts: string[]): HideTarget | null {
  const actor = parts[0] === "profile" && parts[1] ? parseActorParam(parts[1]) : null;
  if (!actor) return null;
  if (parts.length === 2) return { kind: "account", actor };
  return parts.length === 4 && parts[2] === "post" && isValidRecordKey(parts[3])
    ? { kind: "record", actor, collection: POST_COLLECTION, rkey: parts[3], photoLink: false }
    : null;
}

/** What the Hide form asks before hiding, so a whole fotolog isn't hidden by mistake. */
export function describeHideTarget(t: HideTarget): string {
  const who = t.actor.startsWith("did:") ? t.actor : `@${t.actor}`;
  if (t.kind === "account") return `${who}'s whole fotolog`;
  if (t.collection === PHOTO_COLLECTION) return `${who}'s photo ${t.rkey}`;
  return `a post by ${who}`;
}
