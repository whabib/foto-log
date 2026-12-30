import { generateKeyPairSync } from "node:crypto";
import type { NodeSavedSession } from "@atproto/oauth-client-node";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOAuthClient } from "./client";

// What production holds: a client key in OAUTH_PRIVATE_KEY, and sessions in
// the shape @atproto/oauth-client-node 0.5.9 wrote them. The keys are made
// here with node:crypto, not the library, so the shape doesn't follow it.
const KID = "foto-log-2026-10";
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const ISSUER = "https://auth.foto-log.test";
const PDS = "https://pds.foto-log.test";

const mocks = vi.hoisted(() => ({
  clientKey: "",
  sessions: new Map<string, string>(),
  del: vi.fn(),
  safeFetch: vi.fn(),
}));

vi.mock("@/lib/config", () => ({
  isProduction: true,
  baseUrl: "https://foto-log.com",
  secret: () => mocks.clientKey,
}));
vi.mock("@/lib/safe-fetch", () => ({ oauthSafeFetch: mocks.safeFetch }));
vi.mock("./stores", () => ({
  stateStore: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
  sessionStore: {
    get: async (sub: string) => {
      const value = mocks.sessions.get(sub);
      return value && JSON.parse(value);
    },
    set: async (sub: string, session: NodeSavedSession) => void mocks.sessions.set(sub, JSON.stringify(session)),
    del: mocks.del,
  },
  requestLock: async (_name: string, fn: () => unknown) => fn(),
}));

/** A private P-256 JWK: kty, crv, x, y and d. */
const es256Jwk = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });

const dpopJwk = es256Jwk();
const savedSession = JSON.stringify({
  authMethod: { method: "private_key_jwt", kid: KID },
  tokenSet: {
    iss: ISSUER,
    sub: DID,
    aud: PDS,
    scope: "atproto",
    refresh_token: "fake-refresh",
    access_token: "fake-access",
    token_type: "DPoP",
    expires_at: "2099-01-01T00:00:00.000Z",
  },
  dpopJwk,
});

const serverMetadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/oauth/authorize`,
  token_endpoint: `${ISSUER}/oauth/token`,
  pushed_authorization_request_endpoint: `${ISSUER}/oauth/par`,
  require_pushed_authorization_requests: true,
  response_types_supported: ["code"],
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  token_endpoint_auth_signing_alg_values_supported: ["ES256"],
  dpop_signing_alg_values_supported: ["ES256"],
  client_id_metadata_document_supported: true,
};

beforeEach(() => {
  delete (globalThis as { fotologOAuth?: unknown }).fotologOAuth;
  mocks.clientKey = JSON.stringify({ ...es256Jwk(), kid: KID });
  mocks.sessions = new Map([[DID, savedSession]]);
  mocks.del.mockReset();
  // Nothing may reach the network: the servers are answered here.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unexpected fetch")));
  mocks.safeFetch.mockReset().mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const { origin, pathname } = new URL(new Request(input, init).url);
    if (`${origin}${pathname}` === `${ISSUER}/.well-known/oauth-authorization-server`) return Response.json(serverMetadata);
    if (origin === PDS) return Response.json({ ok: true });
    throw new Error(`Unexpected request to ${origin}${pathname}`);
  });
});

describe("a session saved by oauth-client-node 0.5.9", () => {
  it("still restores and signs calls with its DPoP key", async () => {
    const session = await (await getOAuthClient()).restore(DID);
    expect(session.did).toBe(DID);
    expect(await session.getTokenInfo(false)).toMatchObject({ iss: ISSUER, aud: PDS, sub: DID, expired: false });

    const res = await session.fetchHandler("/xrpc/com.atproto.server.getSession");
    expect(await res.json()).toEqual({ ok: true });
    const [input, init] = mocks.safeFetch.mock.lastCall!;
    const { headers } = new Request(input, init);
    expect(headers.get("authorization")).toBe("DPoP fake-access");
    const proof = JSON.parse(Buffer.from(headers.get("dpop")!.split(".")[0], "base64url").toString());
    expect(proof.jwk).toMatchObject({ x: dpopJwk.x, y: dpopJwk.y });

    // Kept as it was, not deleted as malformed.
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.sessions.get(DID)).toBe(savedSession);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the client key", () => {
  it("imports and publishes only its public half", async () => {
    const { x, y } = JSON.parse(mocks.clientKey);
    const { keys } = (await getOAuthClient()).jwks;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kty: "EC", crv: "P-256", kid: KID, x, y });
    expect(keys[0]).not.toHaveProperty("d");
  });
});
