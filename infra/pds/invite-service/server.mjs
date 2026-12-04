// foto-log invite service, on foto-log-pds (see docs/pds.md, "The invite service").
//
// Mints one single-use invite code per request, and does nothing else, so
// foto-log.com can let people sign up without holding the PDS admin
// password. A request must be signed with the shared key in
// pds-invite-key (HMAC-SHA256 over "<timestamp>.<body>"), be at most 5
// minutes old, and carry a nonce that hasn't been seen. Then this calls
// com.atproto.server.createInviteCode with useCount 1 on the local PDS,
// using the admin password from pds.env, and returns { code }.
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
 * - now(), fetch, log: for tests.
 */
export function inviteHandler(opts) {
  const { key, adminPassword, pdsUrl, perHour, perDay } = opts;
  const now = opts.now ?? Date.now;
  const fetchFn = opts.fetch ?? fetch;
  const log = opts.log ?? ((msg, fields) => console.log(JSON.stringify({ msg, ...fields })));
  const minted = []; // times of codes minted in the last day
  const nonces = new Map(); // nonce -> time first seen

  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  return (req, res) => {
    if (req.url !== PATH) return send(res, 404, { error: "NotFound" });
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
      let nonce;
      try {
        nonce = JSON.parse(body).nonce;
      } catch {
        nonce = undefined;
      }
      if (typeof nonce !== "string" || nonce.length < 16 || nonce.length > 128) return send(res, 400, { error: "BadNonce" });
      for (const [n, at] of nonces) if (t - at > 2 * MAX_SKEW_MS) nonces.delete(n);
      if (nonces.has(nonce)) {
        log("Refused a replayed request", { severity: "WARNING" });
        return send(res, 401, { error: "Replayed" });
      }
      nonces.set(nonce, t);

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
            authorization: `Basic ${Buffer.from(`admin:${adminPassword()}`).toString("base64")}`,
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
  });
  const host = process.env.INVITE_HOST ?? "127.0.0.1";
  createServer(handler).listen(port, host, () => console.log(JSON.stringify({ msg: `Listening on ${host}:${port}` })));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
