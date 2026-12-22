/*
 * Notifications (issue #136). Everything for them lives in lib/notify/ and
 * imports nothing from app/, so the consumer can move to its own service.
 */

/** Where notifications go. */
export const CHANNELS = ["email", "sms"] as const;
export type Channel = (typeof CHANNELS)[number];

/** What a member can be notified about. */
export const EVENT_TYPES = ["friend_photo", "group_photo", "photo_comment", "comment_reply"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** The settings table's rows, in order. */
export const EVENT_LABELS: Record<EventType, string> = {
  friend_photo: "Notify me when a friend uploads a photo",
  group_photo: "Notify me when a group I'm a member of gets a new photo",
  photo_comment: "Notify me when someone comments on my photo",
  comment_reply: "Notify me when someone replies to a comment of mine",
};

export const CHANNEL_LABELS: Record<Channel, string> = { email: "Email", sms: "Text message" };

export function isChannel(value: unknown): value is Channel {
  return typeof value === "string" && (CHANNELS as readonly string[]).includes(value);
}

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);
}

/** Most notifications one member gets on one channel in 24 hours; more are dropped. */
export const DAILY_LIMIT = 10;
