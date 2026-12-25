import { decodeFirst, encode } from "cborg";
import { describe, expect, it } from "vitest";
import {
  actionForValue,
  BSKY_MODERATION_DID,
  labelSubject,
  moderationFor,
  parseLabel,
  parseLabelFrame,
  reasonFor,
} from "./moderation";

const POST = "at://did:plc:alice/app.bsky.feed.post/3n5ferwy5z42h";

describe("actionForValue", () => {
  it("removes for !hide and !takedown, ignores informational labels, covers the rest", () => {
    expect(actionForValue("!hide")).toBe("hide");
    expect(actionForValue("!takedown")).toBe("hide");
    expect(actionForValue("impersonation")).toBe("none");
    expect(actionForValue("porn")).toBe("blur");
    expect(actionForValue("some-new-label")).toBe("blur");
  });
});

describe("moderationFor", () => {
  it("takes the strongest action", () => {
    const m = moderationFor(
      [
        { uri: POST, val: "porn" },
        { uri: "did:plc:alice", val: "!takedown" },
      ],
      new Map(),
    );
    expect(m).toEqual({ action: "hide", values: ["porn", "!takedown"] });
  });

  it("drops a subject's labels when an admin shows it", () => {
    expect(moderationFor([{ uri: POST, val: "porn" }], new Map([[POST, "show"]]))).toEqual({ action: "none", values: [] });
  });

  it("hides on an admin's hide, even without labels", () => {
    expect(moderationFor([], new Map([[POST, "hide"]])).action).toBe("hide");
  });

  it("ignores informational labels", () => {
    expect(moderationFor([{ uri: POST, val: "rumor" }], new Map()).action).toBe("none");
  });
});

describe("reasonFor", () => {
  it("names the kind of content", () => {
    expect(reasonFor(["nudity"])).toBe("adult content");
    expect(reasonFor(["graphic-media"])).toBe("graphic content");
    expect(reasonFor(["spam"])).toBe("spam or a scam");
    expect(reasonFor(["intolerant"])).toBe("sensitive content");
  });
});

describe("labelSubject and parseLabel", () => {
  it("splits accounts and records", () => {
    expect(labelSubject("did:plc:alice")).toEqual({ did: "did:plc:alice", collection: null, rkey: null });
    expect(labelSubject(POST)).toEqual({ did: "did:plc:alice", collection: "app.bsky.feed.post", rkey: "3n5ferwy5z42h" });
    expect(labelSubject("https://example.com")).toBeNull();
  });

  it("accepts Bluesky's labels and rejects others", () => {
    const raw = { src: BSKY_MODERATION_DID, uri: POST, val: "porn", cts: "2026-12-24T05:43:30.893Z" };
    expect(parseLabel(raw)).toMatchObject({ uri: POST, val: "porn", neg: false, subjectDid: "did:plc:alice", rkey: "3n5ferwy5z42h" });
    expect(parseLabel({ ...raw, neg: true })?.neg).toBe(true);
    expect(parseLabel({ ...raw, src: "did:plc:someone-else" })).toBeNull();
    expect(parseLabel({ ...raw, val: "Not A Label" })).toBeNull();
    expect(parseLabel({ ...raw, cts: "yesterday" })).toBeNull();
  });
});

describe("parseLabelFrame", () => {
  const frame = (header: unknown, body: unknown) => {
    const a = encode(header);
    const b = encode(body);
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };
  const decode = (d: Uint8Array) => decodeFirst(d) as [unknown, Uint8Array];

  it("reads a #labels frame", () => {
    const labels = [{ src: BSKY_MODERATION_DID, uri: POST, val: "porn", cts: "2026-12-24T05:43:30.893Z", sig: new Uint8Array(64) }];
    const f = parseLabelFrame(frame({ op: 1, t: "#labels" }, { seq: 48937796, labels }), decode);
    expect(f).toMatchObject({ kind: "labels", seq: 48937796 });
    expect(f.kind === "labels" && f.labels[0].val).toBe("porn");
  });

  it("reads errors and notices", () => {
    expect(parseLabelFrame(frame({ op: -1 }, { error: "FutureCursor", message: "too new" }), decode)).toEqual({
      kind: "error",
      error: "FutureCursor",
      message: "too new",
    });
    expect(parseLabelFrame(frame({ op: 1, t: "#info" }, { name: "OutdatedCursor" }), decode)).toEqual({
      kind: "info",
      name: "OutdatedCursor",
      message: null,
    });
  });
});

describe("label versions", () => {
  it("applies a label with a cid only to that version", () => {
    const labels = [{ uri: POST, val: "porn", cid: "bafyold111" }];
    expect(moderationFor(labels, new Map(), new Map([[POST, "bafyold111"]])).action).toBe("blur");
    expect(moderationFor(labels, new Map(), new Map([[POST, "bafynew222"]])).action).toBe("none");
    // Version unknown: applies.
    expect(moderationFor(labels, new Map()).action).toBe("blur");
  });

  it("keeps the cid from the label", () => {
    const raw = { src: BSKY_MODERATION_DID, uri: POST, cid: "bafyreiadxrryve7t3el7ajnop5x7ut4kapeltsi5mj5nd6nm4omaxyokaa", val: "porn", cts: "2026-12-24T05:43:30.893Z" };
    expect(parseLabel(raw)?.cid).toBe(raw.cid);
  });
});
