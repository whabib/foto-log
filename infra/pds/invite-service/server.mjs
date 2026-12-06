// foto-log invite service, on foto-log-pds (see docs/pds.md, "The invite service").
//
// Does two things, so foto-log.com can let people sign up without holding
// the PDS admin password:
// - POST /_foto-log/invite mints one single-use invite code: it calls
//   com.atproto.server.createInviteCode with useCount 1 and returns { code }.
// - POST /_foto-log/delete-unconfirmed with { did } deletes an account that
//   never confirmed its email, and only such an account: the PDS must say its
//   email is unconfirmed and that it was made at least UNCONFIRMED_DAYS ago.
// - POST /_foto-log/account-status with { did } answers { emailConfirmed },
//   from the PDS's own record, so foto-log can check an account without
//   holding its session.
// A request must be signed with the shared key in pds-invite-key
// (HMAC-SHA256 over "<timestamp>.<body>"), be at most 5 minutes old, and
// carry a nonce that hasn't been seen. The admin password comes from pds.env.
//
// No dependencies; runs on Ubuntu's nodejs (18+). systemd passes pds.env
// and the key in as credentials (see foto-log-invite.service), copied when
// the service starts: restart it after changing either.

import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const PATH = "/_foto-log/invite";
export const DELETE_PATH = "/_foto-log/delete-unconfirmed";
export const STATUS_PATH = "/_foto-log/account-status";
const DID = /^did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,253})$/;
const MAX_BODY = 1024;
const MAX_SKEW_MS = 5 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The value of `name` in an env file, or null. */
export function envValue(text, name) {
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && m[1] === name) return m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return null;
}

/** The signature foto-log.com sends: hex HMAC-SHA256 of "<timestamp>.<body>". */
export function sign(key, timestamp, body) {
  return createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex");
}

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The request handler. Options:
 * - key(): the shared key;
 * - adminPassword(): the PDS admin password;
 * - pdsUrl: the PDS (http://127.0.0.1:3000);
 * - perHour, perDay: how many codes it mints in any hour and any 24 hours;
 * - deletesPerDay: how many unconfirmed accounts it deletes in any 24 hours;
 * - unconfirmedDays: how old an unconfirmed account must be to delete;
 * - now(), fetch, log: for tests.
 */
export function inviteHandler(opts) {
  const { key, adminPassword, pdsUrl, perHour, perDay } = opts;
  const deletesPerDay = opts.deletesPerDay ?? 50;
  const unconfirmedDays = opts.unconfirmedDays ?? 7;
  const now = opts.now ?? Date.now;
  const fetchFn = opts.fetch ?? fetch;
  const log = opts.log ?? ((msg, fields) => console.log(JSON.stringify({ msg, ...fields })));
  const minted = []; // times of codes minted in the last day
  const deleted = []; // times of accounts deleted in the last day
  const nonces = new Map(); // nonce -> time first seen
  const adminAuth = () => `Basic ${Buffer.from(`admin:${adminPassword()}`).toString("base64")}`;

  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  return (req, res) => {
    if (req.url !== PATH && req.url !== DELETE_PATH && req.url !== STATUS_PATH) return send(res, 404, { error: "NotFound" });
    if (req.method !== "POST") return send(res, 405, { error: "MethodNotAllowed" });

    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(c);
    });
    req.on("end", async () => {
      if (tooBig) return send(res, 413, { error: "TooLarge" });
      const body = Buffer.concat(chunks).toString("utf8");
      const t = now();

      const timestamp = String(req.headers["x-foto-log-timestamp"] ?? "");
      const signature = String(req.headers["x-foto-log-signature"] ?? "");
      const sent = /^\d{1,15}$/.test(timestamp) ? Number(timestamp) * 1000 : NaN;
      if (!(Math.abs(t - sent) <= MAX_SKEW_MS) || !safeEqual(signature, sign(key(), timestamp, body))) {
        log("Refused an unsigned or stale request", { severity: "WARNING" });
        return send(res, 401, { error: "Unauthorized" });
      }
      let fields;
      try {
        fields = JSON.parse(body);
      } catch {
        fields = {};
      }
      const nonce = fields?.nonce;
      if (typeof nonce !== "string" || nonce.length < 16 || nonce.length > 128) return send(res, 400, { error: "BadNonce" });
      for (const [n, at] of nonces) if (t - at > 2 * MAX_SKEW_MS) nonces.delete(n);
      if (nonces.has(nonce)) {
        log("Refused a replayed request", { severity: "WARNING" });
        return send(res, 401, { error: "Replayed" });
      }
      nonces.set(nonce, t);

      if (req.url === DELETE_PATH) return deleteUnconfirmed(res, fields.did, t);
      if (req.url === STATUS_PATH) return accountStatus(res, fields.did);

      while (minted.length && t - minted[0] > DAY) minted.shift();
      const lastHour = minted.filter((at) => t - at <= HOUR).length;
      if (lastHour >= perHour || minted.length >= perDay) {
        log("Invite limit reached", { severity: "WARNING", lastHour, lastDay: minted.length, perHour, perDay });
        return send(res, 429, { error: "RateLimited" });
      }

      // Reserve the slot before calling the PDS, so overlapping requests
      // can't all pass the limit; given back if no code is minted.
      minted.push(t);
      const release = () => {
        const i = minted.indexOf(t);
        if (i >= 0) minted.splice(i, 1);
      };
      let code;
      try {
        const r = await fetchFn(new URL("/xrpc/com.atproto.server.createInviteCode", pdsUrl), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: adminAuth(),
          },
          body: JSON.stringify({ useCount: 1 }),
          signal: AbortSignal.timeout(10_000),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || typeof data.code !== "string") {
          release();
          log("The PDS didn't mint a code", { severity: "ERROR", status: r.status, error: data.error ?? null });
          return send(res, 502, { error: "PdsError" });
        }
        code = data.code;
      } catch (err) {
        release();
        log("Couldn't reach the PDS", { severity: "ERROR", error: String(err) });
        return send(res, 502, { error: "PdsError" });
      }
      // The code itself isn't logged.
      log("Minted an invite code", { severity: "INFO", lastHour: minted.filter((at) => t - at <= HOUR).length, lastDay: minted.length });
      send(res, 200, { code });
    });
  };

  /** The PDS's record of `did`: { account }, or { missing: true }, or null if the PDS failed. */
  async function accountInfo(did) {
    const info = await fetchFn(new URL(`/xrpc/com.atproto.admin.getAccountInfo?did=${encodeURIComponent(did)}`, pdsUrl), {
      headers: { authorization: adminAuth() },
      signal: AbortSignal.timeout(10_000),
    });
    const account = await info.json().catch(() => ({}));
    if (info.ok) return { account };
    if (account.error === "NotFound") return { missing: true };
    log("The PDS didn't describe an account", { severity: "ERROR", did, status: info.status, error: account.error ?? null });
    return null;
  }

  async function accountStatus(res, did) {
    if (typeof did !== "string" || !DID.test(did)) return send(res, 400, { error: "BadDid" });
    try {
      const found = await accountInfo(did);
      if (!found) return send(res, 502, { error: "PdsError" });
      // A distinct error from an unknown path's NotFound, so an older service can't look like a missing account.
      if (found.missing) return send(res, 404, { error: "AccountNotFound" });
      send(res, 200, { emailConfirmed: Boolean(found.account.emailConfirmedAt) });
    } catch (err) {
      log("Couldn't reach the PDS", { severity: "ERROR", error: String(err) });
      send(res, 502, { error: "PdsError" });
    }
  }

  async function deleteUnconfirmed(res, did, t) {
    if (typeof did !== "string" || !DID.test(did)) return send(res, 400, { error: "BadDid" });
    const full = () => {
      while (deleted.length && t - deleted[0] > DAY) deleted.shift();
      return deleted.length >= deletesPerDay;
    };
    const refuseFull = () => {
      log("Delete limit reached", { severity: "WARNING", lastDay: deleted.length, deletesPerDay });
      return send(res, 429, { error: "RateLimited" });
    };
    if (full()) return refuseFull();
    try {
      // The PDS's own record decides, not the caller.
      const found = await accountInfo(did);
      if (!found) return send(res, 502, { error: "PdsError" });
      if (found.missing) return send(res, 404, { error: "AccountNotFound" });
      const { account } = found;
      if (account.emailConfirmedAt) {
        log("Refused to delete a confirmed account", { severity: "WARNING", did });
        return send(res, 409, { error: "Confirmed" });
      }
      const made = Date.parse(account.indexedAt);
      if (!(t - made >= unconfirmedDays * DAY)) {
        log("Refused to delete a new account", { severity: "WARNING", did, indexedAt: account.indexedAt ?? null });
        return send(res, 409, { error: "TooNew" });
      }
      // Checked again and reserved with no await in between, so overlapping requests can't pass the limit.
      if (full()) return refuseFull();
      deleted.push(t);
      const r = await fetchFn(new URL("/xrpc/com.atproto.admin.deleteAccount", pdsUrl), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: adminAuth() },
        body: JSON.stringify({ did }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        deleted.splice(deleted.indexOf(t), 1);
        log("The PDS didn't delete an account", { severity: "ERROR", did, status: r.status, error: data.error ?? null });
        return send(res, 502, { error: "PdsError" });
      }
    } catch (err) {
      log("Couldn't reach the PDS", { severity: "ERROR", error: String(err) });
      return send(res, 502, { error: "PdsError" });
    }
    log("Deleted an unconfirmed account", { severity: "INFO", did, lastDay: deleted.length });
    send(res, 200, { deleted: true });
  }
}

function main() {
  const dir = process.env.CREDENTIALS_DIRECTORY;
  if (!dir) throw new Error("CREDENTIALS_DIRECTORY isn't set: run this from foto-log-invite.service");
  const key = () => readFileSync(join(dir, "invite-key"), "utf8").trim();
  const adminPassword = () => {
    const pw = envValue(readFileSync(join(dir, "pds.env"), "utf8"), "PDS_ADMIN_PASSWORD");
    if (!pw) throw new Error("PDS_ADMIN_PASSWORD isn't in pds.env");
    return pw;
  };
  if (key().length < 32) throw new Error("The invite key is too short");
  adminPassword();
  const port = Number(process.env.INVITE_PORT ?? 3001);
  const handler = inviteHandler({
    key,
    adminPassword,
    pdsUrl: process.env.PDS_URL ?? "http://127.0.0.1:3000",
    perHour: Number(process.env.INVITE_MAX_PER_HOUR ?? 30),
    perDay: Number(process.env.INVITE_MAX_PER_DAY ?? 200),
    deletesPerDay: Number(process.env.DELETE_MAX_PER_DAY ?? 50),
    unconfirmedDays: Number(process.env.UNCONFIRMED_DAYS ?? 7),
  });
  const host = process.env.INVITE_HOST ?? "127.0.0.1";
  createServer(handler).listen(port, host, () => console.log(JSON.stringify({ msg: `Listening on ${host}:${port}` })));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
