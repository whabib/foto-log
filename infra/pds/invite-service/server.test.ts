import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE_PATH, envValue, inviteHandler, PATH, sign, STATUS_PATH } from "./server.mjs";

const KEY = "k".repeat(64);
let server: Server;
let base: string;
let clock: number;
let pds: ReturnType<typeof vi.fn>;
let n = 0;

async function start(limits = { perHour: 30, perDay: 200 }) {
  server = createServer(
    inviteHandler({
      key: () => KEY,
      adminPassword: () => "admin-pw",
      pdsUrl: "http://127.0.0.1:3000",
      ...limits,
      now: () => clock,
      fetch: pds,
      log: () => {},
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function signed(opts: { nonce?: string; key?: string; at?: number; path?: string; method?: string; did?: string } = {}) {
  const body = JSON.stringify({ nonce: opts.nonce ?? `nonce-${++n}-${"x".repeat(16)}`, ...(opts.did ? { did: opts.did } : {}) });
  const ts = String(Math.floor((opts.at ?? clock) / 1000));
  return fetch(base + (opts.path ?? PATH), {
    method: opts.method ?? "POST",
    headers: { "content-type": "application/json", "x-foto-log-timestamp": ts, "x-foto-log-signature": sign(opts.key ?? KEY, ts, body) },
    body: opts.method === "GET" ? undefined : body,
  });
}

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 3, 18);
  pds = vi.fn(async () => new Response(JSON.stringify({ code: "pds-foto-log-com-abcde-fghij" }), { status: 200 }));
  await start();
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("invite service", () => {
  it("mints a single-use code with the admin password", async () => {
    const res = await signed();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: "pds-foto-log-com-abcde-fghij" });
    const [url, init] = pds.mock.calls[0] as [URL, RequestInit];
    expect(url.href).toBe("http://127.0.0.1:3000/xrpc/com.atproto.server.createInviteCode");
    expect(JSON.parse(init.body as string)).toEqual({ useCount: 1 });
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("admin:admin-pw").toString("base64")}`);
  });

  it("refuses a wrong key, a stale timestamp, a replay, and anything but POST to its one path", async () => {
    expect((await signed({ key: "wrong".repeat(10) })).status).toBe(401);
    expect((await signed({ at: clock - 6 * 60_000 })).status).toBe(401);
    expect((await signed({ nonce: "same-nonce-0123456789" })).status).toBe(200);
    expect((await signed({ nonce: "same-nonce-0123456789" })).status).toBe(401);
    expect((await signed({ nonce: "short" })).status).toBe(400);
    expect((await signed({ path: "/xrpc/com.atproto.admin.getAccountInfos" })).status).toBe(404);
    expect((await signed({ method: "GET" })).status).toBe(405);
    expect(pds).toHaveBeenCalledTimes(1);
  });

  it("limits codes per hour and per day", async () => {
    server.close();
    await start({ perHour: 2, perDay: 3 });
    expect((await signed()).status).toBe(200);
    expect((await signed()).status).toBe(200);
    expect((await signed()).status).toBe(429);
    clock += 61 * 60_000;
    expect((await signed()).status).toBe(200);
    clock += 61 * 60_000;
    expect((await signed()).status).toBe(429);
    clock += 23 * 3_600_000;
    expect((await signed()).status).toBe(200);
  });

  it("holds to the limit when requests overlap", async () => {
    server.close();
    await start({ perHour: 1, perDay: 1 });
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    pds.mockImplementation(async () => {
      await gate;
      return new Response(JSON.stringify({ code: "pds-foto-log-com-abcde-fghij" }), { status: 200 });
    });
    const pending = [signed(), signed(), signed()];
    await new Promise((r) => setTimeout(r, 50));
    finish();
    const statuses = (await Promise.all(pending)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 429, 429]);
    expect(pds).toHaveBeenCalledTimes(1);
  });

  it("reports a PDS failure without counting it", async () => {
    server.close();
    await start({ perHour: 1, perDay: 1 });
    pds.mockResolvedValueOnce(new Response(JSON.stringify({ error: "AuthRequired" }), { status: 401 }));
    expect((await signed()).status).toBe(502);
    expect((await signed()).status).toBe(200);
  });
});

describe("deleting unconfirmed accounts", () => {
  const DID = "did:plc:abcdefghijklmnopqrstuvwx";
  const DAY = 86_400_000;
  /** The PDS: getAccountInfo answers `account`; deleteAccount succeeds. */
  const pdsWith = (account: Record<string, unknown> | null) =>
    pds.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("getAccountInfo")) {
        return account
          ? new Response(JSON.stringify({ did: DID, handle: "newbie.foto-log.com", ...account }), { status: 200 })
          : new Response(JSON.stringify({ error: "NotFound", message: "Account not found" }), { status: 400 });
      }
      return new Response(null, { status: 200 });
    });
  const del = (did = DID) => signed({ path: DELETE_PATH, did });

  it("deletes an account still unconfirmed after a week", async () => {
    pdsWith({ indexedAt: new Date(clock - 8 * DAY).toISOString() });
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    const [infoUrl, infoInit] = pds.mock.calls[0] as [URL, RequestInit];
    expect(infoUrl.href).toBe(`http://127.0.0.1:3000/xrpc/com.atproto.admin.getAccountInfo?did=${encodeURIComponent(DID)}`);
    expect((infoInit.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("admin:admin-pw").toString("base64")}`);
    const [deleteUrl, deleteInit] = pds.mock.calls[1] as [URL, RequestInit];
    expect(deleteUrl.href).toBe("http://127.0.0.1:3000/xrpc/com.atproto.admin.deleteAccount");
    expect(JSON.parse(deleteInit.body as string)).toEqual({ did: DID });
  });

  it("won't delete a confirmed account, a new one, or a missing one", async () => {
    pdsWith({ indexedAt: new Date(clock - 30 * DAY).toISOString(), emailConfirmedAt: new Date(clock - 29 * DAY).toISOString() });
    expect((await del()).status).toBe(409);
    pdsWith({ indexedAt: new Date(clock - 6 * DAY).toISOString() });
    expect((await del()).status).toBe(409);
    pdsWith({});
    expect((await del()).status).toBe(409);
    pdsWith(null);
    const missing = await del();
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "AccountNotFound" });
    expect(pds.mock.calls.every(([url]) => !(url as URL).pathname.endsWith("deleteAccount"))).toBe(true);
  });

  it("needs a signed request with a DID, and doesn't mint codes", async () => {
    pdsWith({ indexedAt: new Date(clock - 8 * DAY).toISOString() });
    expect((await signed({ path: DELETE_PATH, did: DID, key: "wrong".repeat(10) })).status).toBe(401);
    expect((await signed({ path: DELETE_PATH })).status).toBe(400);
    expect((await del("did:plc:../../xrpc")).status).toBe(400);
    expect(pds).not.toHaveBeenCalled();
  });

  it("reports whether an account's email is confirmed, changing nothing", async () => {
    const status = async () => {
      const res = await signed({ path: STATUS_PATH, did: DID });
      return [res.status, await res.json()];
    };
    pdsWith({ indexedAt: new Date(clock - DAY).toISOString() });
    expect(await status()).toEqual([200, { emailConfirmed: false }]);
    pdsWith({ indexedAt: new Date(clock - DAY).toISOString(), emailConfirmedAt: new Date(clock).toISOString() });
    expect(await status()).toEqual([200, { emailConfirmed: true }]);
    pdsWith(null);
    expect(await status()).toEqual([404, { error: "AccountNotFound" }]);
    expect(pds.mock.calls.every(([url]) => (url as URL).pathname.endsWith("getAccountInfo"))).toBe(true);
  });

  it("holds to the delete limit when requests overlap", async () => {
    server.close();
    server = createServer(
      inviteHandler({
        key: () => KEY,
        adminPassword: () => "admin-pw",
        pdsUrl: "http://127.0.0.1:3000",
        perHour: 30,
        perDay: 200,
        deletesPerDay: 1,
        now: () => clock,
        fetch: pds,
        log: () => {},
      }),
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    pds.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("getAccountInfo")) {
        await gate;
        return new Response(JSON.stringify({ did: DID, indexedAt: new Date(clock - 8 * DAY).toISOString() }), { status: 200 });
      }
      return new Response(null, { status: 200 });
    });
    const pending = [del(), del(), del()];
    await new Promise((r) => setTimeout(r, 50));
    finish();
    const statuses = (await Promise.all(pending)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 429, 429]);
    expect(pds.mock.calls.filter(([url]) => (url as URL).pathname.endsWith("deleteAccount"))).toHaveLength(1);
  });

  it("limits deletes per day", async () => {
    server.close();
    server = createServer(
      inviteHandler({
        key: () => KEY,
        adminPassword: () => "admin-pw",
        pdsUrl: "http://127.0.0.1:3000",
        perHour: 30,
        perDay: 200,
        deletesPerDay: 1,
        now: () => clock,
        fetch: pds,
        log: () => {},
      }),
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pdsWith({ indexedAt: new Date(clock - 8 * DAY).toISOString() });
    expect((await del()).status).toBe(200);
    expect((await del()).status).toBe(429);
    clock += DAY + 1;
    pdsWith({ indexedAt: new Date(clock - 8 * DAY).toISOString() });
    expect((await del()).status).toBe(200);
  });
});

describe("envValue", () => {
  it("reads a setting from pds.env", () => {
    const env = "PDS_HOSTNAME=pds.foto-log.com\n# comment\nPDS_ADMIN_PASSWORD=s3cr3t=x\nexport OTHER='q'\n";
    expect(envValue(env, "PDS_ADMIN_PASSWORD")).toBe("s3cr3t=x");
    expect(envValue(env, "OTHER")).toBe("q");
    expect(envValue(env, "MISSING")).toBeNull();
  });
});
