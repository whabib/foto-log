import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveActor = vi.fn();
const fetchFromRepo = vi.fn();
vi.mock("@/lib/identity", () => ({ resolveActor: (d: string) => resolveActor(d) }));
vi.mock("@/lib/repo-fetch", () => ({ fetchFromRepo: (a: unknown, u: (p: URL) => URL) => fetchFromRepo(a, u) }));

const { blueskyProfile, profileFromRecord } = await import("./bsky-profile");
const { thumbnailUrl } = await import("./photos/urls");

const CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const avatarBlob = { $type: "blob", ref: { $link: CID }, mimeType: "image/jpeg", size: 1234 };

describe("profileFromRecord", () => {
  it("gives a thumbnail of the avatar blob and the trimmed description", () => {
    expect(profileFromRecord("did:plc:abc", { avatar: avatarBlob, description: "  Hi there \n" })).toEqual({
      avatar: thumbnailUrl("did:plc:abc", CID),
      description: "Hi there",
    });
  });

  it("drops a missing, malformed or non-image avatar and an empty description", () => {
    const none = { avatar: null, description: null };
    expect(profileFromRecord("did:plc:abc", {})).toEqual(none);
    expect(profileFromRecord("did:plc:abc", null)).toEqual(none);
    expect(profileFromRecord("did:plc:abc", { avatar: { ref: { $link: "../x" }, mimeType: "image/png" } })).toEqual(none);
    expect(profileFromRecord("did:plc:abc", { avatar: { ...avatarBlob, mimeType: "text/html" }, description: " " })).toEqual(none);
  });

  it("reads legacy { cid, mimeType } blobs too", () => {
    expect(profileFromRecord("did:plc:abc", { avatar: { cid: CID, mimeType: "image/png" } }).avatar).toBe(thumbnailUrl("did:plc:abc", CID));
  });
});

describe("blueskyProfile", () => {
  beforeEach(() => {
    resolveActor.mockReset();
    fetchFromRepo.mockReset();
  });

  it("reads app.bsky.actor.profile/self from the account's own PDS", async () => {
    const actor = { did: "did:plc:one", handle: "one.eurosky.social", pds: new URL("https://pds.example.eu") };
    resolveActor.mockResolvedValue(actor);
    fetchFromRepo.mockResolvedValue({ res: json({ value: { avatar: avatarBlob, description: "Bio" } }), actor });
    const profile = await blueskyProfile("did:plc:one");
    expect(profile.description).toBe("Bio");
    const url = fetchFromRepo.mock.calls[0][1](actor.pds) as URL;
    expect(url.origin).toBe("https://pds.example.eu");
    expect(url.pathname).toBe("/xrpc/com.atproto.repo.getRecord");
    expect(Object.fromEntries(url.searchParams)).toEqual({ repo: "did:plc:one", collection: "app.bsky.actor.profile", rkey: "self" });
  });

  it("caches an account with no profile", async () => {
    const actor = { did: "did:plc:two", handle: null, pds: new URL("https://pds.example.com") };
    resolveActor.mockResolvedValue(actor);
    fetchFromRepo.mockResolvedValue({ res: json({ error: "RecordNotFound" }, 400), actor });
    expect(await blueskyProfile("did:plc:two")).toEqual({ avatar: null, description: null });
    expect(await blueskyProfile("did:plc:two")).toEqual({ avatar: null, description: null });
    expect(fetchFromRepo).toHaveBeenCalledTimes(1);
  });

  it("remembers a failed read, so lists don't wait on it again", async () => {
    const actor = { did: "did:plc:three", handle: null, pds: new URL("https://pds.example.com") };
    resolveActor.mockResolvedValue(actor);
    fetchFromRepo.mockResolvedValue({ res: json({ error: "InternalServerError" }, 500), actor });
    expect(await blueskyProfile("did:plc:three")).toEqual({ avatar: null, description: null });
    expect(await blueskyProfile("did:plc:three")).toEqual({ avatar: null, description: null });
    expect(fetchFromRepo).toHaveBeenCalledTimes(1);
  });

  it("gives up on a PDS that doesn't answer in time", async () => {
    vi.useFakeTimers();
    try {
      resolveActor.mockResolvedValue({ did: "did:plc:four", handle: null, pds: new URL("https://slow.example.com") });
      fetchFromRepo.mockReturnValue(new Promise(() => {}));
      const pending = blueskyProfile("did:plc:four");
      await vi.advanceTimersByTimeAsync(2500);
      expect(await pending).toEqual({ avatar: null, description: null });
    } finally {
      vi.useRealTimers();
    }
  });
});
