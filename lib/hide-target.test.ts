import { describe, expect, it } from "vitest";
import { describeHideTarget, parseHideTarget } from "@/lib/hide-target";

const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const photo = (actor: string, rkey: string, photoLink = true) => ({
  kind: "record",
  actor,
  collection: "com.foto-log.photo",
  rkey,
  photoLink,
});

describe("parseHideTarget", () => {
  it("reads photo links", () => {
    expect(parseHideTarget("https://foto-log.com/@warren_eurosky/2026-12-21")).toEqual(photo("warren_eurosky", "2026-12-21-01"));
    expect(parseHideTarget(" foto-log.com/@alice.bsky.social/2026-12-21-03/?x=1#y ")).toEqual(photo("alice.bsky.social", "2026-12-21-03"));
    expect(parseHideTarget(`https://www.foto-log.com/${encodeURIComponent(DID)}/2026-12-21`)).toEqual(photo(DID, "2026-12-21-01"));
  });

  it("reads fotolog links and account names", () => {
    for (const text of ["https://foto-log.com/@warren_eurosky", "@warren_eurosky", "warren_eurosky"]) {
      expect(parseHideTarget(text)).toEqual({ kind: "account", actor: "warren_eurosky" });
    }
    expect(parseHideTarget("alice.bsky.social")).toEqual({ kind: "account", actor: "alice.bsky.social" });
    expect(parseHideTarget(DID)).toEqual({ kind: "account", actor: DID });
  });

  it("reads Bluesky links and at:// addresses", () => {
    const post = { kind: "record", collection: "app.bsky.feed.post", rkey: "3n2jj6vf6ro2r", photoLink: false };
    expect(parseHideTarget("https://bsky.app/profile/alice.bsky.social/post/3n2jj6vf6ro2r")).toEqual({ ...post, actor: "alice.bsky.social" });
    expect(parseHideTarget(`at://${DID}/app.bsky.feed.post/3n2jj6vf6ro2r`)).toEqual({ ...post, actor: DID });
    expect(parseHideTarget(`at://${DID}/com.foto-log.photo/2026-12-21-01`)).toEqual(photo(DID, "2026-12-21-01", false));
  });

  it("keeps a did:web's own percent escape", () => {
    const did = "did:web:example.com%3A8443";
    expect(parseHideTarget(did)).toEqual({ kind: "account", actor: did });
    expect(parseHideTarget(`at://${did}/com.foto-log.photo/2026-12-21-01`)).toEqual(photo(did, "2026-12-21-01", false));
    expect(parseHideTarget(`https://foto-log.com/${encodeURIComponent(did)}`)).toEqual({ kind: "account", actor: did });
  });

  it("doesn't take a fotolog's other pages, or other sites, for the fotolog", () => {
    for (const text of [
      "https://foto-log.com/@warren_eurosky/friends",
      "https://foto-log.com/@warren_eurosky/photos",
      "https://foto-log.com/@warren_eurosky/2026-12-21/more",
      "https://foto-log.com/members",
      "https://foto-log.com/",
      "https://example.com/@warren_eurosky",
      "https://foto-log.com.example.com/@warren_eurosky",
      "https://bsky.app/profile/alice.bsky.social/feed/x",
      "two words",
      "",
    ]) {
      expect(parseHideTarget(text), text).toBeNull();
    }
  });

  it("says when the whole fotolog would go", () => {
    expect(describeHideTarget(parseHideTarget("@warren_eurosky")!)).toBe("@warren_eurosky's whole fotolog");
    expect(describeHideTarget(parseHideTarget("foto-log.com/@warren_eurosky/2026-12-21")!)).toBe("@warren_eurosky's photo 2026-12-21-01");
  });
});
