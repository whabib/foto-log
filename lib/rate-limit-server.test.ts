import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake database holding rate_limit_hit rows; select returns rows for the queried key.
let rows: { bucket: string; key: string; at: Date }[] = [];
let lastWhere: { bucket?: string; key?: string } = {};
const fakeDb = {
  select: () => ({
    from: () => ({
      where: async () => rows.filter((r) => r.bucket === lastWhere.bucket && r.key === lastWhere.key),
    }),
  }),
  insert: () => ({
    values: async (v: { bucket: string; key: string; at: Date }) => {
      rows.push(v);
    },
  }),
};
vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb }));
vi.mock("@/lib/config", () => ({ secret: () => "test-secret" }));

const mod = await import("./rate-limit-server");
const { RATE_LIMITS, RATE_LIMIT_RETENTION_MS, rateLimitKey, takeRateLimit, wouldExceed } = mod;

/** Points the fake select at `who`'s rows in `bucket`. */
const asWho = (bucket: keyof typeof RATE_LIMITS, who: string) => {
  lastWhere = { bucket, key: rateLimitKey(bucket, who) };
};

beforeEach(() => {
  rows = [];
});

describe("wouldExceed", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const ago = (s: number) => new Date(now.getTime() - s * 1000);

  it("allows up to max in the window", () => {
    expect(wouldExceed([ago(10), ago(20)], [{ max: 3, seconds: 60 }], now)).toBe(false);
    expect(wouldExceed([ago(10), ago(20), ago(30)], [{ max: 3, seconds: 60 }], now)).toBe(true);
  });

  it("ignores actions older than the window", () => {
    expect(wouldExceed([ago(10), ago(120), ago(300)], [{ max: 2, seconds: 60 }], now)).toBe(false);
  });

  it("checks every window", () => {
    const windows = [
      { max: 10, seconds: 60 },
      { max: 3, seconds: 3600 },
    ];
    expect(wouldExceed([ago(100), ago(200), ago(300)], windows, now)).toBe(true);
  });
});

describe("takeRateLimit", () => {
  it("counts actions and refuses past the short window, without counting the refusal", async () => {
    asWho("guestbook", "did:plc:alice");
    const now = new Date("2026-12-24T12:00:00Z");
    const max = RATE_LIMITS.guestbook[0].max;
    for (let i = 0; i < max; i++) expect(await takeRateLimit("guestbook", "did:plc:alice", now)).toBe(true);
    expect(await takeRateLimit("guestbook", "did:plc:alice", now)).toBe(false);
    expect(rows).toHaveLength(max);
    // After the short window, allowed again.
    const later = new Date(now.getTime() + RATE_LIMITS.guestbook[0].seconds * 1000 + 1000);
    expect(await takeRateLimit("guestbook", "did:plc:alice", later)).toBe(true);
  });

  it("keeps people and buckets apart", async () => {
    const now = new Date("2026-12-24T12:00:00Z");
    asWho("signIn", "1.2.3.4");
    for (let i = 0; i < RATE_LIMITS.signIn[0].max; i++) await takeRateLimit("signIn", "1.2.3.4", now);
    expect(await takeRateLimit("signIn", "1.2.3.4", now)).toBe(false);
    asWho("signIn", "5.6.7.8");
    expect(await takeRateLimit("signIn", "5.6.7.8", now)).toBe(true);
    asWho("upload", "1.2.3.4");
    expect(await takeRateLimit("upload", "1.2.3.4", now)).toBe(true);
  });

  it("stores a hash, not the address", async () => {
    asWho("signIn", "1.2.3.4");
    await takeRateLimit("signIn", "1.2.3.4");
    expect(rows[0].key).not.toContain("1.2.3.4");
  });
});

it("keeps rows as long as the longest window", () => {
  expect(RATE_LIMIT_RETENTION_MS).toBe(86_400_000);
});
