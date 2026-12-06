import { beforeEach, describe, expect, it, vi } from "vitest";

// One sign-up row (or none), and what was written.
type Row = {
  did: string;
  handle: string;
  email: string | null;
  session: string | null;
  createdAt: Date;
  emailConfirmedAt: Date | null;
  confirmationSentAt: Date | null;
};
let row: Row | null;
let expiring: { did: string; handle: string }[];
const updates: Record<string, unknown>[] = [];
let deletes = 0;
const fakeDb = {
  select: (shape?: Record<string, unknown>) => {
    const rows = () => (shape && !("email" in shape) ? expiring : row ? [row] : []);
    const q = {
      from: () => q,
      where: () => q,
      orderBy: () => q,
      limit: async () => rows(),
    };
    return q;
  },
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: async () => {
        updates.push(values);
        if (row) Object.assign(row, values);
      },
    }),
  }),
  delete: () => ({ where: async () => void deletes++ }),
};
vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb, withLock: (_n: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/config", () => ({ isProduction: false }));
vi.mock("@/lib/crypto", () => ({
  encrypt: (plain: string, context: string) => `enc(${plain}|${context})`,
  decrypt: (token: string) => token.replace(/^enc\((.*)\|.*\)$/, "$1"),
  sign: (v: string) => v,
  unsign: (v: string) => v,
}));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/pds-handles-server", () => ({ FOTO_LOG_PDS_URL: "https://pds.foto-log.com" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
const postToPds = vi.fn();
vi.mock("@/lib/safe-fetch", () => ({ postToPds: (u: URL, b: unknown, h: unknown) => postToPds(u, b, h) }));
const ON_OUR_PDS = { did: "did:plc:newbie", handle: "newbie.foto-log.com", pds: new URL("https://pds.foto-log.com") };
const resolveActor = vi.fn<(did: string, opts: unknown) => Promise<unknown>>(async () => ON_OUR_PDS);
vi.mock("@/lib/identity", () => ({ resolveActor: (d: string, o: unknown) => resolveActor(d, o) }));
const deleteUnconfirmedAccount = vi.fn();
const accountEmailConfirmed = vi.fn();
vi.mock("@/lib/signup-server", () => ({
  deleteUnconfirmedAccount: (d: string) => deleteUnconfirmedAccount(d),
  accountEmailConfirmed: (d: string) => accountEmailConfirmed(d),
}));

const { changeSignupEmail, confirmSignupEmail, expireUnconfirmedSignups, needsEmailConfirmation, resendConfirmation } =
  await import("./signup-confirm-server");

const DID = "did:plc:newbie";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The PDS: refreshSession reports `confirmed`; other calls answer from `answers` by method name. */
function pds(confirmed: boolean, answers: Record<string, () => Response> = {}) {
  postToPds.mockImplementation(async (url: URL) => {
    const method = url.pathname.replace("/xrpc/com.atproto.server.", "");
    if (method === "refreshSession") {
      return json({ accessJwt: "access", refreshJwt: "refresh-2", email: "newbie@example.com", emailConfirmed: confirmed });
    }
    return (answers[method] ?? (() => new Response(null, { status: 200 })))();
  });
}
const called = (method: string) => postToPds.mock.calls.filter(([u]) => (u as URL).pathname.endsWith(method));

beforeEach(() => {
  row = {
    did: DID,
    handle: "newbie.foto-log.com",
    email: "newbie@example.com",
    session: `enc(refresh-1|pds-signup:${DID})`,
    createdAt: new Date(Date.now() - 3_600_000),
    emailConfirmedAt: null,
    confirmationSentAt: new Date(Date.now() - 120_000),
  };
  expiring = [];
  updates.length = 0;
  deletes = 0;
  postToPds.mockReset();
  deleteUnconfirmedAccount.mockReset();
  accountEmailConfirmed.mockReset();
  resolveActor.mockClear();
  accountEmailConfirmed.mockResolvedValue(null);
});

describe("confirmSignupEmail", () => {
  it("confirms with the account's own session and forgets the session", async () => {
    pds(false);
    expect(await confirmSignupEmail(DID, "abcde 12345")).toEqual({ ok: true });
    const [[refreshUrl, refreshBody, refreshHeaders]] = called("refreshSession");
    expect((refreshUrl as URL).href).toBe("https://pds.foto-log.com/xrpc/com.atproto.server.refreshSession");
    expect(refreshBody).toBeUndefined();
    expect(refreshHeaders).toEqual({ authorization: "Bearer refresh-1" });
    const [[, body, headers]] = called("confirmEmail");
    expect(body).toEqual({ email: "newbie@example.com", token: "ABCDE-12345" });
    expect(headers).toEqual({ authorization: "Bearer access" });
    // The rotated refresh token was stored, then dropped once confirmed.
    expect(updates[0]).toEqual({ session: `enc(refresh-2|pds-signup:${DID})` });
    expect(row).toMatchObject({ emailConfirmedAt: expect.any(Date), session: null, email: null });
  });

  it("explains a wrong or expired code, and keeps the account unconfirmed", async () => {
    pds(false, { confirmEmail: () => json({ error: "InvalidToken", message: "Token is invalid" }, 400) });
    expect(await confirmSignupEmail(DID, "ABCDE-12345")).toEqual({ ok: false, message: expect.stringContaining("isn't right") });
    pds(false, { confirmEmail: () => json({ error: "ExpiredToken", message: "Token is expired" }, 400) });
    expect(await confirmSignupEmail(DID, "ABCDE-12345")).toEqual({ ok: false, message: expect.stringContaining("expired") });
    expect(row?.emailConfirmedAt).toBeNull();
  });

  it("refuses something that isn't a code without asking the PDS", async () => {
    expect(await confirmSignupEmail(DID, "hello")).toMatchObject({ ok: false });
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("counts an email already confirmed elsewhere", async () => {
    pds(true);
    expect(await confirmSignupEmail(DID, "ABCDE-12345")).toEqual({ ok: true });
    expect(called("confirmEmail")).toHaveLength(0);
    expect(row?.emailConfirmedAt).toBeInstanceOf(Date);
  });
});

describe("resendConfirmation", () => {
  it("asks the PDS for a new code", async () => {
    pds(false);
    expect(await resendConfirmation(DID)).toEqual({ ok: true });
    expect(called("requestEmailConfirmation")).toHaveLength(1);
    expect(row?.confirmationSentAt?.getTime()).toBeGreaterThan(Date.now() - 1000);
  });

  it("waits a minute between codes", async () => {
    if (row) row.confirmationSentAt = new Date(Date.now() - 10_000);
    expect(await resendConfirmation(DID)).toEqual({ ok: false, message: expect.stringMatching(/wait 5\d seconds/) });
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("checks the wait again once it holds the account's lock", async () => {
    // Another request sends a code while this one waits for the lock.
    postToPds.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("refreshSession")) {
        if (row) row.confirmationSentAt = new Date();
        return json({ accessJwt: "access", refreshJwt: "refresh-2", email: "newbie@example.com", emailConfirmed: false });
      }
      return new Response(null, { status: 200 });
    });
    expect(await resendConfirmation(DID)).toEqual({ ok: false, message: expect.stringContaining("wait") });
    expect(called("requestEmailConfirmation")).toHaveLength(0);
  });

  it("passes on the PDS's own limit", async () => {
    pds(false, { requestEmailConfirmation: () => json({ error: "RateLimitExceeded" }, 429) });
    expect(await resendConfirmation(DID)).toEqual({ ok: false, message: expect.stringContaining("an hour") });
  });
});

describe("changeSignupEmail", () => {
  it("changes the address without a code, then sends one to it", async () => {
    pds(false);
    expect(await changeSignupEmail(DID, " Maria@Example.com ")).toEqual({ ok: true });
    expect(called("updateEmail")[0][1]).toEqual({ email: "Maria@Example.com" });
    expect(called("requestEmailConfirmation")).toHaveLength(1);
    expect(row?.email).toBe("maria@example.com");
  });

  it("shows the PDS's reason for refusing an address", async () => {
    pds(false, { updateEmail: () => json({ error: "InvalidRequest", message: "This email address is already in use" }, 400) });
    expect(await changeSignupEmail(DID, "taken@example.com")).toEqual({ ok: false, message: "This email address is already in use" });
    expect(called("requestEmailConfirmation")).toHaveLength(0);
  });

  it("checks the address first", async () => {
    expect(await changeSignupEmail(DID, "nope")).toMatchObject({ ok: false });
    expect(postToPds).not.toHaveBeenCalled();
  });
});

describe("needsEmailConfirmation", () => {
  it("holds back an unconfirmed sign-up", async () => {
    pds(false);
    expect(await needsEmailConfirmation(DID)).toBe(true);
  });

  it("asks the invite service first, without the stored session", async () => {
    accountEmailConfirmed.mockResolvedValueOnce(false);
    expect(await needsEmailConfirmation(DID)).toBe(true);
    accountEmailConfirmed.mockResolvedValueOnce(true);
    expect(await needsEmailConfirmation(DID)).toBe(false);
    expect(row).toMatchObject({ emailConfirmedAt: expect.any(Date), session: null });
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("lets through confirmed accounts, ones confirmed elsewhere, and ones not made through /signup", async () => {
    pds(true);
    expect(await needsEmailConfirmation(DID)).toBe(false);
    expect(row?.emailConfirmedAt).toBeInstanceOf(Date);
    expect(await needsEmailConfirmation(DID)).toBe(false);
    row = null;
    expect(await needsEmailConfirmation(DID)).toBe(false);
  });

  it("still holds it back when the PDS can't be asked", async () => {
    postToPds.mockResolvedValue(json({ error: "ExpiredToken" }, 400));
    expect(await needsEmailConfirmation(DID)).toBe(true);
  });

  it("lets through a sign-up that moved to another PDS, without asking ours", async () => {
    resolveActor.mockResolvedValueOnce({ ...ON_OUR_PDS, pds: new URL("https://pds.example.com") });
    expect(await needsEmailConfirmation(DID)).toBe(false);
    expect(resolveActor).toHaveBeenCalledWith(DID, { fresh: true });
    expect(accountEmailConfirmed).not.toHaveBeenCalled();
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("still holds it back when its PDS can't be looked up", async () => {
    resolveActor.mockResolvedValueOnce(null);
    pds(false);
    expect(await needsEmailConfirmation(DID)).toBe(true);
  });
});

describe("expireUnconfirmedSignups", () => {
  it("deletes week-old unconfirmed accounts through the invite service", async () => {
    expiring = [
      { did: "did:plc:a", handle: "a.foto-log.com" },
      { did: "did:plc:b", handle: "b.foto-log.com" },
      { did: "did:plc:c", handle: "c.foto-log.com" },
      { did: "did:plc:d", handle: "d.foto-log.com" },
    ];
    deleteUnconfirmedAccount
      .mockResolvedValueOnce("deleted")
      .mockResolvedValueOnce("gone")
      .mockResolvedValueOnce("confirmed")
      .mockResolvedValueOnce("failed");
    expect(await expireUnconfirmedSignups()).toEqual({ deleted: 2, confirmed: 1, failed: 1 });
    expect(deleteUnconfirmedAccount.mock.calls.map(([d]) => d)).toEqual(["did:plc:a", "did:plc:b", "did:plc:c", "did:plc:d"]);
    expect(deletes).toBe(2);
  });
});
