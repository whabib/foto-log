import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/config", () => ({ isProduction: false }));
vi.mock("@/lib/crypto", () => ({ sign: (v: string) => v, unsign: (v: string) => v }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/pds-handles-server", () => ({ FOTO_LOG_PDS_URL: "https://pds.foto-log.com" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
const resolveActor = vi.fn();
vi.mock("@/lib/identity", () => ({ resolveActor: (did: string) => resolveActor(did) }));
const postToPds = vi.fn();
vi.mock("@/lib/safe-fetch", () => ({ postToPds: (u: URL, b: unknown, h: unknown) => postToPds(u, b, h) }));

const { checkPdsPassword, deletePdsAccount, isHostedOnFotoLogPds, requestPdsAccountDeleteCode } = await import(
  "./pds-account-delete-server"
);

const did = "did:plc:alice";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const calls = () => postToPds.mock.calls.map(([u]) => (u as URL).pathname.replace("/xrpc/", ""));

beforeEach(() => {
  postToPds.mockReset();
  resolveActor.mockReset();
});

describe("requestPdsAccountDeleteCode", () => {
  it("makes a session with the password, asks for the code with it, then ends the session", async () => {
    postToPds.mockImplementation(async (url: URL, body: unknown, headers: Record<string, string>) => {
      if (url.pathname.endsWith("createSession")) {
        expect(body).toEqual({ identifier: did, password: "pw" });
        return json(200, { did, accessJwt: "access", refreshJwt: "refresh" });
      }
      if (url.pathname.endsWith("requestAccountDelete")) {
        expect(headers).toEqual({ authorization: "Bearer access" });
        return new Response(null, { status: 200 });
      }
      expect(headers).toEqual({ authorization: "Bearer refresh" });
      return new Response(null, { status: 200 });
    });
    expect(await requestPdsAccountDeleteCode(did, "pw")).toEqual({ ok: true });
    expect(calls()).toEqual([
      "com.atproto.server.createSession",
      "com.atproto.server.requestAccountDelete",
      "com.atproto.server.deleteSession",
    ]);
  });

  it("stops at a wrong password", async () => {
    postToPds.mockResolvedValue(json(401, { error: "AuthenticationRequired", message: "Invalid identifier or password" }));
    expect(await requestPdsAccountDeleteCode(did, "nope")).toEqual({ ok: false, failure: "password" });
    expect(calls()).toEqual(["com.atproto.server.createSession"]);
  });

  it("says when the account needs a two-factor code to sign in", async () => {
    postToPds.mockResolvedValue(json(401, { error: "AuthFactorTokenRequired" }));
    expect(await requestPdsAccountDeleteCode(did, "pw")).toEqual({ ok: false, failure: "two-factor" });
  });

  it("refuses an empty password without asking the PDS", async () => {
    expect(await requestPdsAccountDeleteCode(did, "")).toEqual({ ok: false, failure: "password" });
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("ends the session even when the code request fails", async () => {
    postToPds.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("createSession")) return json(200, { did, accessJwt: "a", refreshJwt: "r" });
      if (url.pathname.endsWith("requestAccountDelete")) return json(500, { error: "InternalServerError" });
      return new Response(null, { status: 200 });
    });
    expect(await requestPdsAccountDeleteCode(did, "pw")).toEqual({ ok: false, failure: "other" });
    expect(calls()).toContain("com.atproto.server.deleteSession");
  });

  it("is a failure, and ends the session, when the code request can't reach the PDS", async () => {
    postToPds.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("createSession")) return json(200, { did, accessJwt: "a", refreshJwt: "r" });
      if (url.pathname.endsWith("requestAccountDelete")) throw new Error("down");
      return new Response(null, { status: 200 });
    });
    expect(await requestPdsAccountDeleteCode(did, "pw")).toEqual({ ok: false, failure: "other" });
    expect(calls()).toContain("com.atproto.server.deleteSession");
  });

  it("refuses a session for another account", async () => {
    postToPds.mockResolvedValueOnce(json(200, { did: "did:plc:bob", accessJwt: "a", refreshJwt: "r" }));
    expect(await requestPdsAccountDeleteCode(did, "pw")).toEqual({ ok: false, failure: "other" });
  });

  it("is a failure when the PDS can't be reached", async () => {
    postToPds.mockRejectedValue(new Error("down"));
    expect(await requestPdsAccountDeleteCode(did, "pw")).toEqual({ ok: false, failure: "other" });
  });
});

describe("checkPdsPassword", () => {
  it("makes and ends a session", async () => {
    postToPds.mockImplementation(async (url: URL) =>
      url.pathname.endsWith("createSession")
        ? json(200, { did, accessJwt: "a", refreshJwt: "r" })
        : new Response(null, { status: 200 }),
    );
    expect(await checkPdsPassword(did, "pw")).toEqual({ ok: true });
    expect(calls()).toEqual(["com.atproto.server.createSession", "com.atproto.server.deleteSession"]);
  });
});

describe("deletePdsAccount", () => {
  it("sends the DID, password and code", async () => {
    postToPds.mockResolvedValue(new Response(null, { status: 200 }));
    expect(await deletePdsAccount(did, "pw", "ABCDE-12345")).toEqual({ ok: true });
    expect(postToPds.mock.calls[0][1]).toEqual({ did, password: "pw", token: "ABCDE-12345" });
    expect(calls()).toEqual(["com.atproto.server.deleteAccount"]);
  });

  it("tells a wrong code from an expired one", async () => {
    postToPds.mockResolvedValueOnce(json(400, { error: "InvalidToken", message: "Token is invalid" }));
    expect(await deletePdsAccount(did, "pw", "ABCDE-12345")).toEqual({ ok: false, failure: "code" });
    postToPds.mockResolvedValueOnce(json(400, { error: "ExpiredToken", message: "Token is expired" }));
    expect(await deletePdsAccount(did, "pw", "ABCDE-12345")).toEqual({ ok: false, failure: "expired" });
  });

  it("takes 401 as a wrong password", async () => {
    postToPds.mockResolvedValue(json(401, { error: "AuthRequired", message: "Invalid did or password" }));
    expect(await deletePdsAccount(did, "pw", "ABCDE-12345")).toEqual({ ok: false, failure: "password" });
  });
});

describe("isHostedOnFotoLogPds", () => {
  it("checks the DID document's PDS", async () => {
    resolveActor.mockResolvedValueOnce({ did, handle: "alice.foto-log.com", pds: new URL("https://pds.foto-log.com") });
    expect(await isHostedOnFotoLogPds(did)).toBe(true);
    resolveActor.mockResolvedValueOnce({ did, handle: "alice.bsky.social", pds: new URL("https://morel.us-east.host.bsky.network") });
    expect(await isHostedOnFotoLogPds(did)).toBe(false);
    resolveActor.mockRejectedValueOnce(new Error("x"));
    expect(await isHostedOnFotoLogPds(did)).toBe(false);
  });
});
