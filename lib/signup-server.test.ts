import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pdsSignup, signupSettings } from "@/lib/db/schema";

// A small fake database: settings row, sign-ups today, inserts.
let settingsRow: Record<string, unknown> | undefined;
let signupsToday = 0;
const inserted: { table: unknown; values: unknown }[] = [];
const chain = (rows: () => unknown[]) => {
  const q = {
    from: (t: unknown) => ((q as { table?: unknown }).table = t, q),
    where: () => q,
    limit: async () => rows(),
    then: (res: (v: unknown) => unknown) => Promise.resolve(rows()).then(res),
  };
  return q;
};
const fakeDb = {
  select: (shape?: Record<string, unknown>) => {
    const q = chain(() => {
      const table = (q as unknown as { table: unknown }).table;
      if (table === signupSettings) return settingsRow ? [settingsRow] : [];
      if (table === pdsSignup && shape && "n" in shape) return [{ n: signupsToday }];
      return [];
    });
    return q;
  },
  insert: (table: unknown) => ({
    values: (values: unknown) => {
      inserted.push({ table, values });
      return { onConflictDoNothing: async () => {}, onConflictDoUpdate: async () => {} };
    },
  }),
  delete: () => ({ where: async () => {} }),
};
vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb, withLock: (_n: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/config", () => ({ secret: () => "test-secret" }));
vi.mock("@/lib/crypto", () => ({ encrypt: (plain: string, context: string) => `enc(${plain}|${context})` }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
const didForName = vi.fn();
const isNameHeld = vi.fn();
const holderOfPdsHandle = vi.fn();
const postToPds = vi.fn();
vi.mock("@/lib/fotolog-name-server", () => ({ didForName: (n: string) => didForName(n) }));
vi.mock("@/lib/account-delete-server", () => ({ isNameHeld: (n: string) => isNameHeld(n) }));
vi.mock("@/lib/pds-handles-server", () => ({
  FOTO_LOG_PDS_URL: "https://pds.foto-log.com",
  holderOfPdsHandle: (l: string) => holderOfPdsHandle(l),
}));
vi.mock("@/lib/safe-fetch", () => ({ postToPds: (u: URL, b: unknown, h: unknown) => postToPds(u, b, h) }));

const { accountEmailConfirmed, checkSignupHandle, createPdsAccount, deleteUnconfirmedAccount } = await import("./signup-server");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** The invite service (global fetch). */
const inviteFetch = vi.fn();
vi.stubGlobal("fetch", (url: string, init: RequestInit) => inviteFetch(url, init));
/** The invite service gives a code; the PDS's createAccount answers `account`. */
const pds = (account: () => Response) => {
  inviteFetch.mockImplementation(async () => json({ code: "pds-foto-log-com-abcde-fghij" }));
  postToPds.mockImplementation(async () => account());
};
const input = { label: "newbie", email: "newbie@example.com", password: "correct horse" };

beforeEach(() => {
  settingsRow = undefined;
  signupsToday = 0;
  inserted.length = 0;
  for (const f of [didForName, isNameHeld, holderOfPdsHandle, postToPds, inviteFetch]) f.mockReset();
  didForName.mockResolvedValue(null);
  isNameHeld.mockResolvedValue(false);
  holderOfPdsHandle.mockResolvedValue(null);
  process.env.PDS_INVITE_KEY = "invite-key";
});

describe("checkSignupHandle", () => {
  it("accepts a free name, with or without .foto-log.com", async () => {
    expect(await checkSignupHandle("Newbie")).toEqual({ ok: true, label: "newbie", handle: "newbie.foto-log.com", name: "newbie" });
    expect(await checkSignupHandle("newbie.foto-log.com")).toMatchObject({ ok: true, label: "newbie" });
    expect(await checkSignupHandle("mary-jane")).toMatchObject({ ok: true, name: null });
  });

  it("refuses bad syntax, reserved words, taken and held names, and existing handles", async () => {
    expect(await checkSignupHandle("a_b")).toMatchObject({ ok: false });
    expect(await checkSignupHandle("pds")).toEqual({ ok: false, message: "That name is reserved." });
    didForName.mockResolvedValueOnce("did:plc:other");
    expect(await checkSignupHandle("newbie")).toEqual({ ok: false, message: "That name is taken." });
    isNameHeld.mockResolvedValueOnce(true);
    expect(await checkSignupHandle("newbie")).toEqual({ ok: false, message: "That name is taken." });
    holderOfPdsHandle.mockResolvedValueOnce("did:plc:other");
    expect(await checkSignupHandle("newbie")).toEqual({ ok: false, message: "That name is taken." });
    holderOfPdsHandle.mockRejectedValueOnce(new Error("down"));
    expect(await checkSignupHandle("newbie")).toMatchObject({ ok: false });
  });
});

describe("createPdsAccount", () => {
  it("gets a single-use invite from the invite service, creates the account and counts it", async () => {
    pds(() => json({ did: "did:plc:newbie", handle: "newbie.foto-log.com", accessJwt: "x", refreshJwt: "y" }));
    expect(await createPdsAccount(input)).toEqual({ ok: true, handle: "newbie.foto-log.com", did: "did:plc:newbie", accessJwt: "x" });
    const [inviteUrl, inviteInit] = inviteFetch.mock.calls[0] as [string, RequestInit];
    expect(inviteUrl).toBe("http://10.128.0.2:3001/_foto-log/invite");
    expect(inviteInit.method).toBe("POST");
    const inviteBody = JSON.parse(inviteInit.body as string);
    expect(inviteBody).toEqual({ nonce: expect.stringMatching(/^[0-9a-f]{32}$/) });
    const headers = inviteInit.headers as Record<string, string>;
    expect(Math.abs(Number(headers["x-foto-log-timestamp"]) - Date.now() / 1000)).toBeLessThan(5);
    expect(headers["x-foto-log-signature"]).toBe(
      createHmac("sha256", "invite-key").update(`${headers["x-foto-log-timestamp"]}.${inviteInit.body}`).digest("hex"),
    );
    expect(headers.authorization).toBeUndefined();
    const [accountUrl, accountBody, accountHeaders] = postToPds.mock.calls[0];
    expect((accountUrl as URL).pathname).toBe("/xrpc/com.atproto.server.createAccount");
    expect(accountBody).toEqual({ handle: "newbie.foto-log.com", email: input.email, password: input.password, inviteCode: "pds-foto-log-com-abcde-fghij" });
    // The invite key goes only to the invite service.
    expect(accountHeaders).toEqual({});
    // Unconfirmed: the address and the (encrypted) refresh token are kept for confirming.
    expect(inserted).toEqual([
      {
        table: pdsSignup,
        values: { did: "did:plc:newbie", handle: "newbie.foto-log.com", email: input.email, session: "enc(y|pds-signup:did:plc:newbie)" },
      },
    ]);
  });

  it("stops at the daily cap, or when sign-up is off, before touching the PDS", async () => {
    signupsToday = 20;
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "full" });
    signupsToday = 0;
    settingsRow = { enabled: false, limited: true, dailyCap: 20, extraDay: null, extra: 0 };
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "closed" });
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("goes past 20 with no limit", async () => {
    signupsToday = 500;
    settingsRow = { enabled: true, limited: false, dailyCap: 20, extraDay: null, extra: 0 };
    pds(() => json({ did: "did:plc:newbie", accessJwt: "x", refreshJwt: "y" }));
    expect(await createPdsAccount(input)).toMatchObject({ ok: true });
  });

  it("doesn't count a sign-up the PDS refuses, and explains why", async () => {
    pds(() => json({ error: "HandleNotAvailable", message: "Reserved handle" }, 400));
    expect(await createPdsAccount(input)).toEqual({ ok: false, reason: "invalid", errors: { handle: "Reserved handle." } });
    pds(() => json({ error: "InvalidRequest", message: "This email address is not supported, please use a different email." }, 400));
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "invalid", errors: { email: expect.any(String) } });
    pds(() => json({ error: "InternalServerError" }, 500));
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "failed" });
    expect(inserted).toEqual([]);
  });

  it("fails cleanly when the invite service refuses", async () => {
    inviteFetch.mockImplementation(async () => json({ error: "RateLimited" }, 429));
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "failed" });
    inviteFetch.mockRejectedValue(new Error("connect ETIMEDOUT"));
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "failed" });
    expect(postToPds).not.toHaveBeenCalled();
    expect(inserted).toEqual([]);
  });

  it("is unavailable without the invite key", async () => {
    delete process.env.PDS_INVITE_KEY;
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(postToPds).not.toHaveBeenCalled();
    expect(inviteFetch).not.toHaveBeenCalled();
  });
});

describe("deleteUnconfirmedAccount", () => {
  it("asks the invite service, signed, to delete one account", async () => {
    inviteFetch.mockImplementation(async () => json({ deleted: true }));
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("deleted");
    const [url, init] = inviteFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://10.128.0.2:3001/_foto-log/delete-unconfirmed");
    expect(JSON.parse(init.body as string)).toEqual({ nonce: expect.stringMatching(/^[0-9a-f]{32}$/), did: "did:plc:newbie" });
    const headers = init.headers as Record<string, string>;
    expect(headers["x-foto-log-signature"]).toBe(
      createHmac("sha256", "invite-key").update(`${headers["x-foto-log-timestamp"]}.${init.body}`).digest("hex"),
    );
  });

  it("reports what the service found instead of deleting", async () => {
    inviteFetch.mockImplementationOnce(async () => json({ error: "AccountNotFound" }, 404));
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("gone");
    // An older service without the path: not proof the account is gone.
    inviteFetch.mockImplementationOnce(async () => json({ error: "NotFound" }, 404));
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("failed");
    inviteFetch.mockImplementationOnce(async () => json({ error: "Confirmed" }, 409));
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("confirmed");
    inviteFetch.mockImplementationOnce(async () => json({ error: "TooNew" }, 409));
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("too-new");
    inviteFetch.mockRejectedValueOnce(new Error("connect ETIMEDOUT"));
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("failed");
    delete process.env.PDS_INVITE_KEY;
    expect(await deleteUnconfirmedAccount("did:plc:newbie")).toBe("failed");
  });
});

describe("accountEmailConfirmed", () => {
  it("asks the invite service, and says when it can't tell", async () => {
    inviteFetch.mockImplementationOnce(async () => json({ emailConfirmed: true }));
    expect(await accountEmailConfirmed("did:plc:newbie")).toBe(true);
    const [url, init] = inviteFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://10.128.0.2:3001/_foto-log/account-status");
    expect(JSON.parse(init.body as string)).toMatchObject({ did: "did:plc:newbie" });
    inviteFetch.mockImplementationOnce(async () => json({ emailConfirmed: false }));
    expect(await accountEmailConfirmed("did:plc:newbie")).toBe(false);
    inviteFetch.mockImplementationOnce(async () => json({ error: "NotFound" }, 404));
    expect(await accountEmailConfirmed("did:plc:newbie")).toBeNull();
    delete process.env.PDS_INVITE_KEY;
    expect(await accountEmailConfirmed("did:plc:newbie")).toBeNull();
  });
});
