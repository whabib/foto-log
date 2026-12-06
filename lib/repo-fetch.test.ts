import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveActor = vi.fn();
vi.mock("@/lib/identity", () => ({ resolveActor: (a: string, o: unknown) => resolveActor(a, o) }));
vi.mock("@/lib/safe-fetch", () => ({ fetchFromPds: vi.fn() }));

const { fetchFromRepo } = await import("./repo-fetch");

const OLD = { did: "did:plc:abc", handle: "alice.foto-log.com", pds: new URL("https://pds.foto-log.com") };
const NEW = { did: "did:plc:abc", handle: "alice.example.com", pds: new URL("https://pds.example.com") };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const url = (pds: URL) => new URL("/xrpc/com.atproto.repo.getRecord?repo=did:plc:abc", pds);

describe("fetchFromRepo", () => {
  const fetcher = vi.fn<(u: URL) => Promise<Response>>();
  beforeEach(() => {
    fetcher.mockReset();
    resolveActor.mockReset();
  });

  it("fetches from the actor's PDS, without looking it up again", async () => {
    fetcher.mockResolvedValueOnce(json({ value: 1 }));
    const { res, actor } = await fetchFromRepo(OLD, url, fetcher);
    expect(await res.json()).toEqual({ value: 1 });
    expect(actor).toBe(OLD);
    expect(fetcher.mock.calls[0][0].origin).toBe("https://pds.foto-log.com");
    expect(resolveActor).not.toHaveBeenCalled();
  });

  it("leaves other 400s alone", async () => {
    fetcher.mockResolvedValueOnce(json({ error: "InvalidSwap" }, 400));
    const { res } = await fetchFromRepo(OLD, url, fetcher);
    expect(res.status).toBe(400);
    expect(resolveActor).not.toHaveBeenCalled();
  });

  it.each(["InvalidRequest", "RecordNotFound"])(
    "on %s, looks the account up again at most once per ten minutes",
    async (error) => {
      const actor = { ...OLD, did: `did:plc:${error.toLowerCase()}` };
      fetcher.mockImplementation(async (u) => (u.origin === OLD.pds.origin ? json({ error }, 400) : json({ value: 3 })));
      resolveActor.mockResolvedValue({ ...NEW, did: actor.did });
      const first = await fetchFromRepo(actor, url, fetcher);
      expect(await first.res.json()).toEqual({ value: 3 });
      expect(first.actor.pds.origin).toBe("https://pds.example.com");
      const second = await fetchFromRepo(actor, url, fetcher);
      expect(second.res.status).toBe(400);
      expect(resolveActor).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["AccountDeactivated", "RepoDeactivated", "RepoNotFound"])(
    "follows a member who moved when the old PDS says %s",
    async (error) => {
      fetcher.mockResolvedValueOnce(json({ error }, 400)).mockResolvedValueOnce(json({ value: 2 }));
      resolveActor.mockResolvedValueOnce(NEW);
      const { res, actor } = await fetchFromRepo(OLD, url, fetcher);
      expect(resolveActor).toHaveBeenCalledWith("did:plc:abc", { fresh: true });
      expect(fetcher.mock.calls[1][0].origin).toBe("https://pds.example.com");
      expect(await res.json()).toEqual({ value: 2 });
      expect(actor).toBe(NEW);
    },
  );

  it("keeps the first answer when the account hasn't moved, or can't be looked up", async () => {
    fetcher.mockImplementation(async () => json({ error: "AccountDeactivated" }, 400));
    resolveActor.mockResolvedValueOnce(OLD).mockResolvedValueOnce(null);
    for (let i = 0; i < 2; i++) {
      const { res, actor } = await fetchFromRepo(OLD, url, fetcher);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "AccountDeactivated" });
      expect(actor).toBe(OLD);
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
