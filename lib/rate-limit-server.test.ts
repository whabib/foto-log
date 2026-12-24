import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A fake database holding rate_limit_hit rows. A select renders the real
 * WHERE clause takeRateLimit builds and filters rows by its parameters
 * (bucket, key, earliest time), so a wrong or missing filter fails the tests.
 * Transactions run one at a time, like the advisory lock.
 */
type Row = { bucket: string; key: string; at: Date };
let rows: Row[] = [];
let lockCalls = 0;
const dialect = new PgDialect();
const filterBy = (where: SQL) => {
  const { sql, params } = dialect.sqlToQuery(where);
  expect(sql).toMatch(/"bucket" = \$1 and "rate_limit_hit"\."key" = \$2 and "rate_limit_hit"\."at" >= \$3/);
  const [bucket, key, since] = params as [string, string, string | Date];
  const from = new Date(since).getTime();
  return rows.filter((r) => r.bucket === bucket && r.key === key && r.at.getTime() >= from);
};
const tx = {
  execute: async () => {
    lockCalls++;
  },
  select: () => ({ from: () => ({ where: async (where: SQL) => filterBy(where) }) }),
  insert: () => ({
    values: async (v: Row) => {
      rows.push(v);
    },
  }),
};
let queue: Promise<unknown> = Promise.resolve();
const fakeDb = {
  transaction: <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
    const run = queue.then(() => fn(tx));
    queue = run.catch(() => {});
    return run;
  },
};
vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb }));
vi.mock("@/lib/config", () => ({ secret: () => "test-secret" }));

const { RATE_LIMITS, RATE_LIMIT_RETENTION_MS, takeRateLimit, wouldExceed } = await import("./rate-limit-server");

beforeEach(() => {
  rows = [];
  lockCalls = 0;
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
  const now = new Date("2026-12-24T12:00:00Z");

  it("counts actions and refuses past the short window, without counting the refusal", async () => {
    const max = RATE_LIMITS.guestbook[0].max;
    for (let i = 0; i < max; i++) expect(await takeRateLimit("guestbook", "did:plc:alice", now)).toBe(true);
    expect(await takeRateLimit("guestbook", "did:plc:alice", now)).toBe(false);
    expect(rows).toHaveLength(max);
    const later = new Date(now.getTime() + RATE_LIMITS.guestbook[0].seconds * 1000 + 1000);
    expect(await takeRateLimit("guestbook", "did:plc:alice", later)).toBe(true);
  });

  it("keeps people and buckets apart", async () => {
    for (let i = 0; i < RATE_LIMITS.signIn[0].max; i++) await takeRateLimit("signIn", "1.2.3.4", now);
    expect(await takeRateLimit("signIn", "1.2.3.4", now)).toBe(false);
    expect(await takeRateLimit("signIn", "5.6.7.8", now)).toBe(true);
    expect(await takeRateLimit("upload", "1.2.3.4", now)).toBe(true);
  });

  it("admits a parallel burst only up to the limit, under the lock", async () => {
    const max = RATE_LIMITS.guestbook[0].max;
    const results = await Promise.all(
      Array.from({ length: max + 5 }, () => takeRateLimit("guestbook", "did:plc:bob", now)),
    );
    expect(results.filter(Boolean)).toHaveLength(max);
    expect(rows).toHaveLength(max);
    expect(lockCalls).toBe(max + 5);
  });

  it("stores a hash, not the address", async () => {
    await takeRateLimit("signIn", "1.2.3.4", now);
    expect(rows[0].key).not.toContain("1.2.3.4");
  });
});

it("keeps rows as long as the longest window", () => {
  expect(RATE_LIMIT_RETENTION_MS).toBe(86_400_000);
});
