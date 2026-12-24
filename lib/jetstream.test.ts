import { describe, expect, it } from "vitest";
import {
  DEFAULT_JETSTREAM_URLS,
  eventTimeUs,
  friendChange,
  identityChange,
  INSTANCE_RESERVE_MS,
  instanceTimeLimit,
  jetstreamBases,
  jetstreamUrl,
  photoChange,
  postDelete,
  readFirstWorking,
} from "./jetstream";

const did = "did:plc:abcdefghijklmnopqrstuvwx";

describe("jetstreamUrl", () => {
  it("asks for photos and posts, from the cursor", () => {
    const url = new URL(jetstreamUrl("wss://js.example/subscribe", 1700000000000000));
    expect(url.searchParams.getAll("wantedCollections")).toEqual(["com.foto-log.photo", "com.foto-log.friend", "app.bsky.feed.post"]);
    expect(url.searchParams.get("cursor")).toBe("1700000000000000");
    expect(new URL(jetstreamUrl("wss://js.example/subscribe", null)).searchParams.has("cursor")).toBe(false);
  });
});

describe("jetstreamBases", () => {
  it("uses the defaults unless JETSTREAM_URL is set", () => {
    expect(jetstreamBases(undefined)).toEqual(DEFAULT_JETSTREAM_URLS);
    expect(jetstreamBases(" ")).toEqual(DEFAULT_JETSTREAM_URLS);
    expect(jetstreamBases("wss://a/subscribe")).toEqual(["wss://a/subscribe"]);
    expect(jetstreamBases("wss://a/subscribe, wss://b/subscribe")).toEqual(["wss://a/subscribe", "wss://b/subscribe"]);
  });
});

describe("readFirstWorking", () => {
  it("keeps Bluesky's instances first, with microcosm's after them", () => {
    const hosts = DEFAULT_JETSTREAM_URLS.map((u) => new URL(u).host);
    expect(hosts.slice(0, 4).every((h) => h.endsWith(".bsky.network"))).toBe(true);
    expect(hosts.slice(4)).toEqual(["jetstream.fire.hose.cam", "jetstream2.fr.hose.cam"]);
  });

  it("stops at the first instance that doesn't stall", async () => {
    const tried: string[] = [];
    const last = await readFirstWorking(["a", "b", "c"], async (base) => {
      tried.push(base);
      return base === "a";
    });
    expect(tried).toEqual(["a", "b"]);
    expect(last).toBe("b");
  });

  it("stops without reading when out of time", async () => {
    const tried: string[] = [];
    const last = await readFirstWorking(["a", "b"], async (base) => {
      if (base === "b") return null;
      tried.push(base);
      return true;
    });
    expect(tried).toEqual(["a"]);
    expect(last).toBe("a");
  });

  it("leaves every backup a turn when the instances before it stall silently", async () => {
    // A virtual clock: catchUp's 45-second budget, and its 10-second idle timeout.
    const budgetMs = 45_000;
    const idleMs = 10_000;
    let now = 0;
    const tried: string[] = [];
    const last = await readFirstWorking(DEFAULT_JETSTREAM_URLS, async (base, instancesAfter) => {
      const timeLeft = budgetMs - now;
      if (timeLeft <= 0) return null;
      const limit = instanceTimeLimit(timeLeft, instancesAfter);
      const host = new URL(base).host;
      tried.push(host);
      // Every instance but the last connects and then says nothing.
      if (host !== "jetstream2.fr.hose.cam") {
        now += Math.min(limit, idleMs);
        return true;
      }
      now += 1_000;
      return false;
    });
    expect(tried).toHaveLength(DEFAULT_JETSTREAM_URLS.length);
    expect(last).toBe("wss://jetstream2.fr.hose.cam/subscribe");
    expect(now).toBeLessThanOrEqual(budgetMs);
  });

  it("gives the first instance most of the time, and never less than one reserve", () => {
    expect(instanceTimeLimit(45_000, 5)).toBe(20_000);
    expect(instanceTimeLimit(45_000, 0)).toBe(45_000);
    expect(instanceTimeLimit(8_000, 3)).toBe(INSTANCE_RESERVE_MS);
    expect(instanceTimeLimit(3_000, 3)).toBe(3_000);
  });

  it("picks up new photos from the community backup when all of Bluesky's are down", async () => {
    const event = {
      did,
      time_us: 1700000000000000,
      kind: "commit",
      commit: { operation: "create", collection: "com.foto-log.photo", rkey: "2026-12-24-01", cid: "bafy", record: { $type: "com.foto-log.photo" } },
    };
    const picked: string[] = [];
    const tried: string[] = [];
    const last = await readFirstWorking(DEFAULT_JETSTREAM_URLS, async (base) => {
      const host = new URL(base).host;
      tried.push(host);
      // Bluesky's are unreachable: no events, so the read stalls.
      if (host.endsWith(".bsky.network")) return true;
      const change = photoChange(event);
      if (change?.kind === "put") picked.push(change.rkey);
      return false;
    });
    expect(tried).toHaveLength(5);
    expect(last).toBe("wss://jetstream.fire.hose.cam/subscribe");
    expect(picked).toEqual(["2026-12-24-01"]);
  });
});

describe("photoChange", () => {
  const commit = (operation: string, extra: object = {}) => ({
    did,
    time_us: 1700000000000000,
    kind: "commit",
    commit: { operation, collection: "com.foto-log.photo", rkey: "2026-11-15-01", ...extra },
  });

  it("reads creates, updates and deletes", () => {
    expect(photoChange(commit("create", { cid: "bafy", record: { a: 1 } }))).toEqual({
      kind: "put",
      did,
      rkey: "2026-11-15-01",
      cid: "bafy",
      record: { a: 1 },
      created: true,
    });
    expect(photoChange(commit("update", { cid: "bafy", record: { a: 1 } }))).toMatchObject({ kind: "put", created: false });
    expect(photoChange(commit("delete"))).toEqual({ kind: "delete", did, rkey: "2026-11-15-01" });
  });

  it("ignores everything else", () => {
    expect(photoChange({ did, kind: "identity", time_us: 1 })).toBeNull();
    expect(photoChange({ ...commit("create", { cid: "x", record: {} }), commit: { operation: "create", collection: "app.bsky.feed.post", rkey: "x", cid: "x", record: {} } })).toBeNull();
    expect(photoChange(commit("create"))).toBeNull();
    expect(photoChange(null)).toBeNull();
  });
});

describe("eventTimeUs", () => {
  it("reads the cursor", () => {
    expect(eventTimeUs({ time_us: 1700000000000000 })).toBe(1700000000000000);
    expect(eventTimeUs({ time_us: "1" })).toBeNull();
    expect(eventTimeUs({})).toBeNull();
  });
});

describe("identityChange", () => {
  it("returns the DID of an identity event", () => {
    expect(identityChange({ kind: "identity", did: "did:plc:abc", identity: { handle: "a.test" } })).toBe("did:plc:abc");
  });
  it("ignores other events", () => {
    expect(identityChange({ kind: "commit", did: "did:plc:abc" })).toBeNull();
    expect(identityChange({ kind: "account", did: "did:plc:abc" })).toBeNull();
    expect(identityChange(null)).toBeNull();
  });
});

describe("post deletes", () => {
  it("reads only post deletes", () => {
    const event = (operation: string, collection = "app.bsky.feed.post") => ({
      did,
      time_us: 1700000000000000,
      kind: "commit",
      commit: { operation, collection, rkey: "3abc" },
    });
    expect(postDelete(event("delete"))).toEqual({ did, rkey: "3abc" });
    expect(postDelete(event("create"))).toBeNull();
    expect(postDelete(event("delete", "com.foto-log.photo"))).toBeNull();
    expect(postDelete({ kind: "identity", did })).toBeNull();
  });
});

describe("friendChange", () => {
  const owner = "did:plc:owner";
  const friend = "did:plc:friend";
  const commit = (operation: string, extra: Record<string, unknown> = {}) => ({
    did: owner,
    time_us: 1,
    kind: "commit",
    commit: { operation, collection: "com.foto-log.friend", rkey: friend, ...extra },
  });
  const record = { $type: "com.foto-log.friend", subject: friend, createdAt: "2026-12-01T00:00:00.000Z" };

  it("reads creates and updates as puts", () => {
    expect(friendChange(commit("create", { record }))).toEqual({ kind: "put", did: owner, rkey: friend, record });
    expect(friendChange(commit("update", { record }))).toEqual({ kind: "put", did: owner, rkey: friend, record });
  });

  it("reads deletes", () => {
    expect(friendChange(commit("delete"))).toEqual({ kind: "delete", did: owner, rkey: friend });
  });

  it("ignores other collections, puts without a record and other events", () => {
    const photo = commit("create", { record });
    expect(friendChange({ ...photo, commit: { ...photo.commit, collection: "com.foto-log.photo" } })).toBeNull();
    expect(friendChange(commit("create"))).toBeNull();
    expect(friendChange({ did: owner, kind: "identity" })).toBeNull();
  });
});
