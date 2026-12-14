import { createHmac, timingSafeEqual } from "node:crypto";
import { type Channel, type EventType, isChannel, isEventType } from "./kinds";

/** What an unsubscribe link turns off: one event on one channel for one member. */
export type UnsubscribeTarget = { did: string; channel: Channel; event: EventType };

function mac(key: Buffer | string, payload: string): Buffer {
  return createHmac("sha256", key).update(`notify-unsubscribe:${payload}`).digest();
}

/**
 * A signed token naming `target`, for one-click unsubscribe links that work
 * without signing in. It doesn't expire: an old email's link should still work.
 */
export function unsubscribeToken(key: Buffer | string, target: UnsubscribeTarget): string {
  const payload = Buffer.from(JSON.stringify([target.did, target.channel, target.event])).toString("base64url");
  return `${payload}.${mac(key, payload).toString("base64url")}`;
}

/** The target a token names, if its signature is good; otherwise null. */
export function readUnsubscribeToken(key: Buffer | string, token: string): UnsubscribeTarget | null {
  const dot = token.indexOf(".");
  if (dot <= 0 || token.length > 2000) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = mac(key, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const [did, channel, event] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown[];
    if (typeof did !== "string" || !did.startsWith("did:") || !isChannel(channel) || !isEventType(event)) return null;
    return { did, channel, event };
  } catch {
    return null;
  }
}
