import { type Channel, DAILY_LIMIT } from "./kinds";

/** One channel of a possible recipient, as stored. */
export type ChannelState = {
  kind: Channel;
  address: string;
  verified: boolean;
  optedOut: boolean;
  disabled: boolean;
};

/** Someone who might be told about an event. */
export type Candidate = {
  did: string;
  banned: boolean;
  /** The channels they turned this event on for. */
  wants: Channel[];
  channels: ChannelState[];
};

export type Delivery = { did: string; channel: Channel; address: string };

/**
 * Who gets the notification, and where: each candidate's wanted channels
 * that are verified, not opted out and not disabled. Nobody is told about
 * their own action (`exclude`: the actor, and for a group photo the group),
 * and banned members get nothing. Each member appears once.
 */
export function planDeliveries(candidates: Candidate[], exclude: string[]): Delivery[] {
  const skip = new Set(exclude);
  const seen = new Set<string>();
  const out: Delivery[] = [];
  for (const c of candidates) {
    if (skip.has(c.did) || c.banned || seen.has(c.did)) continue;
    seen.add(c.did);
    for (const kind of new Set(c.wants)) {
      const ch = c.channels.find((x) => x.kind === kind);
      if (ch && ch.verified && !ch.optedOut && !ch.disabled) out.push({ did: c.did, channel: kind, address: ch.address });
    }
  }
  return out;
}

/** Whether one more notification fits after `sentToday` in the last 24 hours. */
export function withinDailyLimit(sentToday: number): boolean {
  return sentToday < DAILY_LIMIT;
}
