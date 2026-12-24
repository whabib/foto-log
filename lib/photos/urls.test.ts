import { afterEach, describe, expect, it, vi } from "vitest";
import { blobProxyPath, blueskyPostUrl, cdnImageUrl, cdnThumbnailUrl, displayName, fallbackImageUrl, friendsPath, imageUrl, memberImageUrl, memberPath, ownImagesFirst, parseActorParam, photoKeyPath, photoPath, thumbnailUrl } from "./urls";

describe("photoPath", () => {
  it("uses @handle when there is one, otherwise the DID", () => {
    expect(photoPath({ did: "did:plc:abc", handle: "alice.bsky.social" }, "2026-10-14")).toBe(
      "/@alice.bsky.social/2026-10-14",
    );
    expect(photoPath({ did: "did:plc:abc", handle: null }, "2026-10-14")).toBe("/did:plc:abc/2026-10-14");
  });
});

describe("photoKeyPath", () => {
  const alice = { did: "did:plc:abc", handle: "alice.bsky.social" };
  it("puts a day's first photo at the date and later ones at their key", () => {
    expect(photoKeyPath(alice, "2026-10-14-01")).toBe("/@alice.bsky.social/2026-10-14");
    expect(photoKeyPath(alice, "2026-10-14-02")).toBe("/@alice.bsky.social/2026-10-14-02");
  });
});

describe("parseActorParam", () => {
  it("accepts @handle, handle, encoded @ and DIDs", () => {
    expect(parseActorParam("@alice.bsky.social")).toBe("alice.bsky.social");
    expect(parseActorParam("%40Alice.bsky.social")).toBe("alice.bsky.social");
    expect(parseActorParam("alice.bsky.social")).toBe("alice.bsky.social");
    expect(parseActorParam("did:plc:ewvi7nxzyoun6zhxrhs64oiz")).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
  });

  it("accepts Fotolog names, case-insensitively, only with the @", () => {
    expect(parseActorParam("@warren")).toBe("warren");
    expect(parseActorParam("%40Cypher_1")).toBe("cypher_1");
    expect(parseActorParam("warren")).toBeNull();
    expect(parseActorParam("@_warren")).toBeNull();
  });

  it("rejects things that aren't handles or DIDs", () => {
    expect(parseActorParam("login")).toBeNull();
    expect(parseActorParam("@")).toBeNull();
    expect(parseActorParam("%E0%A4%A")).toBeNull();
    expect(parseActorParam("../etc")).toBeNull();
  });
});

describe("other URLs", () => {
  it("builds image and bsky.app URLs", () => {
    expect(cdnImageUrl("did:plc:abc", "bafkrei123")).toBe(
      "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkrei123@jpeg",
    );
    expect(blueskyPostUrl("at://did:plc:abc/app.bsky.feed.post/3l3qo2vutsw2b")).toBe(
      "https://bsky.app/profile/did:plc:abc/post/3l3qo2vutsw2b",
    );
    expect(blueskyPostUrl("at://did:plc:abc/app.bsky.feed.like/3l3")).toBeNull();
  });
});

describe("memberPath and thumbnailUrl", () => {
  it("builds member page paths and CDN thumbnail URLs", () => {
    expect(memberPath({ did: "did:plc:abc", handle: "alice.bsky.social" })).toBe("/@alice.bsky.social");
    expect(memberPath({ did: "did:plc:abc", handle: null })).toBe("/did:plc:abc");
    expect(cdnThumbnailUrl("did:plc:abc", "bafy")).toBe("https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:abc/bafy@jpeg");
  });
});

describe("Fotolog names in paths", () => {
  const m = { did: "did:plc:abc", handle: "alice.bsky.social", name: "alice" };
  it("uses the name when it's primary, without an @ in display", () => {
    expect(memberPath(m)).toBe("/@alice");
    expect(photoPath(m, "2026-10-14")).toBe("/@alice/2026-10-14");
    expect(friendsPath(m)).toBe("/@alice/friends");
    expect(displayName(m)).toBe("alice");
    expect(displayName({ did: "did:plc:abc", handle: "alice.bsky.social", name: null })).toBe("alice.bsky.social");
    expect(displayName({ did: "did:plc:abc", handle: null })).toBe("did:plc:abc");
  });
});

describe("image fallback URLs", () => {
  afterEach(() => vi.unstubAllEnvs());
  const did = "did:plc:abc";
  const cid = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  it("builds the proxy path for a blob", () => {
    expect(blobProxyPath(did, cid)).toBe(`/api/blob/did%3Aplc%3Aabc/${cid}`);
    // A did:web's own percent escape is escaped again, so it survives Next decoding the segment.
    expect(blobProxyPath("did:web:example.com%3A8443", cid)).toBe(`/api/blob/did%3Aweb%3Aexample.com%253A8443/${cid}`);
  });

  it("uses Bluesky's CDN first by default, with our copy as the fallback", () => {
    vi.stubEnv("IMAGE_SOURCE", "");
    expect(ownImagesFirst()).toBe(false);
    expect(imageUrl(did, cid)).toBe(cdnImageUrl(did, cid));
    expect(memberImageUrl(did, cid)).toBe(cdnImageUrl(did, cid));
    expect(thumbnailUrl(did, cid)).toBe(cdnThumbnailUrl(did, cid));
    expect(fallbackImageUrl(imageUrl(did, cid))).toBe(blobProxyPath(did, cid));
    expect(fallbackImageUrl(thumbnailUrl(did, cid))).toBe(`${blobProxyPath(did, cid)}/thumb`);
    expect(fallbackImageUrl(thumbnailUrl("did:web:example.com%3A8443", cid))).toBe(
      `${blobProxyPath("did:web:example.com%3A8443", cid)}/thumb`,
    );
  });

  it("uses our copy first with IMAGE_SOURCE=foto-log, with Bluesky's CDN as the fallback", () => {
    vi.stubEnv("IMAGE_SOURCE", "foto-log");
    expect(ownImagesFirst()).toBe(true);
    expect(imageUrl(did, cid)).toBe(blobProxyPath(did, cid));
    expect(thumbnailUrl(did, cid)).toBe(`${blobProxyPath(did, cid)}/thumb`);
    expect(fallbackImageUrl(imageUrl(did, cid))).toBe(cdnImageUrl(did, cid));
    expect(fallbackImageUrl(memberImageUrl(did, cid))).toBe(cdnImageUrl(did, cid));
    expect(fallbackImageUrl(thumbnailUrl(did, cid))).toBe(cdnThumbnailUrl(did, cid));
    expect(fallbackImageUrl(thumbnailUrl("did:web:example.com%3A8443", cid))).toBe(
      cdnThumbnailUrl("did:web:example.com%3A8443", cid),
    );
  });

  it("has no fallback for other URLs", () => {
    expect(fallbackImageUrl(`${blobProxyPath(did, cid)}/other`)).toBeNull();
    expect(fallbackImageUrl(`/api/blob/not-a-did/${cid}`)).toBeNull();
    expect(fallbackImageUrl(`https://cdn.bsky.app/img/avatar/plain/${did}/${cid}@jpeg`)).toBeNull();
    expect(fallbackImageUrl(`https://evil.example/img/feed_fullsize/plain/${did}/${cid}@jpeg`)).toBeNull();
    expect(fallbackImageUrl("blob:https://foto-log.com/123")).toBeNull();
  });
});
