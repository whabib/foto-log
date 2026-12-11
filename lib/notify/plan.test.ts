import { describe, expect, it } from "vitest";
import { DAILY_LIMIT } from "./kinds";
import { type Candidate, type ChannelState, planDeliveries, withinDailyLimit } from "./plan";

const email = (over: Partial<ChannelState> = {}): ChannelState => ({
  kind: "email",
  address: "a@example.com",
  verified: true,
  optedOut: false,
  disabled: false,
  ...over,
});
const sms = (over: Partial<ChannelState> = {}): ChannelState => ({
  kind: "sms",
  address: "+12125551234",
  verified: true,
  optedOut: false,
  disabled: false,
  ...over,
});
const person = (did: string, over: Partial<Candidate> = {}): Candidate => ({
  did,
  banned: false,
  wants: ["email", "sms"],
  channels: [email(), sms()],
  ...over,
});

describe("planDeliveries", () => {
  it("sends to each wanted, usable channel", () => {
    expect(planDeliveries([person("a")], [])).toEqual([
      { did: "a", channel: "email", address: "a@example.com" },
      { did: "a", channel: "sms", address: "+12125551234" },
    ]);
  });

  it("only where they asked", () => {
    expect(planDeliveries([person("a", { wants: ["sms"] })], []).map((d) => d.channel)).toEqual(["sms"]);
  });

  it("skips the actor, the group and banned members", () => {
    expect(planDeliveries([person("actor"), person("group"), person("b", { banned: true }), person("c")], ["actor", "group"]).map((d) => d.did)).toEqual([
      "c",
      "c",
    ]);
  });

  it("skips unconfirmed, opted-out and bounced channels", () => {
    expect(planDeliveries([person("a", { channels: [email({ verified: false }), sms({ optedOut: true })] })], [])).toEqual([]);
    expect(planDeliveries([person("a", { channels: [email({ disabled: true })] })], [])).toEqual([]);
  });

  it("skips a wanted channel that doesn't exist", () => {
    expect(planDeliveries([person("a", { channels: [email()] })], []).map((d) => d.channel)).toEqual(["email"]);
  });

  it("sends to each member once", () => {
    expect(planDeliveries([person("a", { wants: ["email", "email"] }), person("a")], [])).toHaveLength(1);
  });
});

describe("withinDailyLimit", () => {
  it(`allows ${DAILY_LIMIT} a day`, () => {
    expect(withinDailyLimit(0)).toBe(true);
    expect(withinDailyLimit(DAILY_LIMIT - 1)).toBe(true);
    expect(withinDailyLimit(DAILY_LIMIT)).toBe(false);
  });
});
