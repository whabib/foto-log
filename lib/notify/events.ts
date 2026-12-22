import type { EventType } from "./kinds";

/*
 * Events: what happened, published by producers to Pub/Sub (or handled
 * in-process in local dev). The consumer decides who gets told.
 */

export type FriendPhotoEvent = {
  type: "friend_photo";
  /** The member who posted, whose repo holds the photo. */
  actorDid: string;
  rkey: string;
  /** ISO time the photo was created. */
  at: string;
};

export type GroupPhotoEvent = {
  type: "group_photo";
  /** The group whose repo holds the photo. */
  groupDid: string;
  /** Who posted it: a member, or the group itself. */
  actorDid: string;
  rkey: string;
  at: string;
};

export type PhotoCommentEvent = {
  type: "photo_comment";
  /** Who signed the guestbook. */
  actorDid: string;
  /** The photo's owner. */
  ownerDid: string;
  /** The rkey of the photo's Bluesky post, in the owner's repo. */
  postRkey: string;
  /** The guestbook entry (a Bluesky reply) in the commenter's repo. */
  commentUri: string;
  text: string;
  at: string;
};

export type CommentReplyEvent = {
  type: "comment_reply";
  /** Who replied. */
  actorDid: string;
  /** The photo's owner, whose guestbook it is. */
  ownerDid: string;
  /** The rkey of the photo's Bluesky post, in the owner's repo. */
  postRkey: string;
  /** The guestbook entry replied to; its author is the one notified. */
  parentUri: string;
  /** The reply (a Bluesky reply) in the replier's repo. */
  commentUri: string;
  text: string;
  at: string;
};

export type NotifyEvent = FriendPhotoEvent | GroupPhotoEvent | PhotoCommentEvent | CommentReplyEvent;

/** The DID whose repo an at:// URI is in, or null if it isn't one. */
export function didOfAtUri(uri: string): string | null {
  const m = /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._:%-]+)\//.exec(uri);
  return m ? m[1] : null;
}

/** The longest comment text carried in an event; Bluesky posts are shorter. */
const MAX_TEXT = 3000;

const DID_RE = /^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2000}$/;
const RKEY_RE = /^[a-zA-Z0-9._:~-]{1,512}$/;
const AT_URI_RE = /^at:\/\/did:[a-z]+:[a-zA-Z0-9._:%-]+\/[a-zA-Z0-9.-]+\/[a-zA-Z0-9._:~-]+$/;

const isDid = (v: unknown): v is string => typeof v === "string" && DID_RE.test(v);
const isRkey = (v: unknown): v is string => typeof v === "string" && RKEY_RE.test(v);
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** A key naming the event, for deduplication: the same photo or comment always gives the same key. */
export function eventKey(event: NotifyEvent): string {
  switch (event.type) {
    case "friend_photo":
      return `friend_photo:at://${event.actorDid}/com.foto-log.photo/${event.rkey}`;
    case "group_photo":
      return `group_photo:at://${event.groupDid}/com.foto-log.photo/${event.rkey}`;
    case "photo_comment":
      return `photo_comment:${event.commentUri}`;
    case "comment_reply":
      return `comment_reply:${event.commentUri}`;
  }
}

/** The event in `value` (parsed JSON), checked field by field, or null if it isn't one. */
export function parseEvent(value: unknown): NotifyEvent | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  switch (v.type as EventType) {
    case "friend_photo":
      if (!isDid(v.actorDid) || !isRkey(v.rkey) || !isTime(v.at)) return null;
      return { type: "friend_photo", actorDid: v.actorDid, rkey: v.rkey, at: v.at };
    case "group_photo":
      if (!isDid(v.groupDid) || !isDid(v.actorDid) || !isRkey(v.rkey) || !isTime(v.at)) return null;
      return { type: "group_photo", groupDid: v.groupDid, actorDid: v.actorDid, rkey: v.rkey, at: v.at };
    case "photo_comment":
      if (
        !isDid(v.actorDid) ||
        !isDid(v.ownerDid) ||
        !isRkey(v.postRkey) ||
        typeof v.commentUri !== "string" ||
        !AT_URI_RE.test(v.commentUri) ||
        typeof v.text !== "string" ||
        v.text.length > MAX_TEXT ||
        !isTime(v.at)
      ) {
        return null;
      }
      return {
        type: "photo_comment",
        actorDid: v.actorDid,
        ownerDid: v.ownerDid,
        postRkey: v.postRkey,
        commentUri: v.commentUri,
        text: v.text,
        at: v.at,
      };
    case "comment_reply":
      if (
        !isDid(v.actorDid) ||
        !isDid(v.ownerDid) ||
        !isRkey(v.postRkey) ||
        typeof v.parentUri !== "string" ||
        !AT_URI_RE.test(v.parentUri) ||
        typeof v.commentUri !== "string" ||
        !AT_URI_RE.test(v.commentUri) ||
        typeof v.text !== "string" ||
        v.text.length > MAX_TEXT ||
        !isTime(v.at)
      ) {
        return null;
      }
      return {
        type: "comment_reply",
        actorDid: v.actorDid,
        ownerDid: v.ownerDid,
        postRkey: v.postRkey,
        parentUri: v.parentUri,
        commentUri: v.commentUri,
        text: v.text,
        at: v.at,
      };
    default:
      return null;
  }
}

/**
 * The event in a Pub/Sub push request body
 * (`{"message":{"data":"<base64 JSON>",…},"subscription":…}`), or null.
 */
export function parsePushBody(body: unknown): NotifyEvent | null {
  const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== "string") return null;
  try {
    return parseEvent(JSON.parse(Buffer.from(data, "base64").toString("utf8")));
  } catch {
    return null;
  }
}

/** Jetstream photos older than this when seen don't notify: a long replay shouldn't send stale alerts. */
export const MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;

/** Whether a photo created at `createdAt` is recent enough to notify about. */
export function freshEnough(createdAt: string | Date, now = new Date()): boolean {
  const t = typeof createdAt === "string" ? Date.parse(createdAt) : createdAt.getTime();
  return !Number.isNaN(t) && now.getTime() - t <= MAX_EVENT_AGE_MS;
}
