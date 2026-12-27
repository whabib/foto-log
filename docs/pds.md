# PDS (pds.foto-log.com)

foto-log's own ATProto PDS, so people can get an account (and a `name.foto-log.com` handle) hosted by foto-log instead of Bluesky. Set up 2026-11-30 in two phases: Phase 1, one invite-only PDS on a small VM at `https://pds.foto-log.com`; Phase 2, `name.foto-log.com` handles, announcing it to Bluesky's relay, and backups. Since Phase 3, people sign up at foto-log.com/signup, with a daily cap (see [Signing up](#signing-up)). What's left is at the end.

It runs the stock [bluesky-social/pds](https://github.com/bluesky-social/pds) installer: Docker Compose with `caddy` (TLS), `pds` (`ghcr.io/bluesky-social/pds:0.4`) and `watchtower` (updates the images nightly). The one change is the Caddy image: foto-log builds its own with the Google Cloud DNS module, for the wildcard certificate (see [HTTPS for handles](#https-for-handles)).

## Resources

All in project `foto-log-app`.

| Resource | Name / value |
|---|---|
| VM | `foto-log-pds`, zone `us-central1-a`, e2-small (2 shared vCPU, 2 GB), Ubuntu 24.04 LTS (amd64), Shielded VM (secure boot, vTPM, integrity monitoring), deletion protection on, OS Login, network tag `pds` |
| Boot disk | `foto-log-pds-r`, 30 GB regional pd-balanced, replicated in `us-central1-a` and `us-central1-b` since 2026-12-25 (see [Regional disk](#regional-disk)). `/pds` (SQLite databases, config) lives on it; blobs (images) live in Cloud Storage since 2026-11-30 |
| Blobs bucket | `gs://foto-log-pds-blobs` (us-central1): uniform access, public access prevention, versioning, noncurrent versions deleted after 30 days. Mounted at `/pds/blocks` with gcsfuse (see [Images in Cloud Storage](#images-in-cloud-storage)) |
| Static IP | `foto-log-pds-ip` (regional, us-central1): `35.223.75.163`. IPv4 only: the default subnet isn't dual-stack |
| Service account | `foto-log-pds@foto-log-app.iam.gserviceaccount.com`, only `roles/logging.logWriter` and `roles/monitoring.metricWriter` on the project and `roles/storage.objectCreator` on the backups bucket, `roles/storage.objectAdmin` on the Litestream bucket, `roles/storage.objectAdmin` and `roles/storage.legacyBucketReader` on the blobs bucket, `roles/dns.admin` on the `foto-log-acme` zone only, and the custom project role `dnsZoneLister` (just `dns.managedZones.list`, which the Caddy DNS plugin needs to find the zone). Scope `cloud-platform`, limited by IAM. It can't read any secrets or touch other DNS zones' records |
| Snapshots | Schedule `foto-log-pds-daily` on the boot disk (and on the old zonal disk until it's deleted): daily at 08:00 UTC, kept 7 days, stored in us-central1, kept if the disk is deleted |
| DNS (Route 53) | `pds.foto-log.com` A `35.223.75.163` and `*.foto-log.com` A `35.223.75.163`, TTL 300. `foto-log.com`, `www` and the Resend records have their own records, so the wildcard doesn't affect them |
| Cloud DNS zone | `foto-log-acme` for `acme.foto-log.com`, public, only for ACME DNS-01 challenges. Route 53 delegates it (NS `ns-cloud-e1..e4.googledomains.com`) and has `_acme-challenge.foto-log.com` CNAME `_acme-challenge.acme.foto-log.com` |
| Backups bucket | `gs://foto-log-pds-backups` (us-central1): uniform access, public access prevention, versioning, objects and noncurrent versions deleted after 30 days. The VM's service account has only `roles/storage.objectCreator` on it: it can add backups but not read, overwrite or delete them |
| Litestream bucket | `gs://foto-log-pds-litestream` (us-central1): uniform access, public access prevention, soft delete 7 days (the default), no versioning. Litestream's continuous copies of the SQLite databases (see [Backups](#backups)). The VM's service account has `roles/storage.objectAdmin` on it, because Litestream lists, reads and deletes its own files |
| Uptime check | `foto-log-pds-health`: GET `https://pds.foto-log.com/xrpc/_health` every 5 minutes, expects `"version"` |
| Uptime check | `foto-log-pds-blob`: GET the canary image through `com.atproto.sync.getBlob` every 5 minutes, expects 200 (see [Monitoring the image mount](#monitoring-the-image-mount)) |
| Alert policy | "pds.foto-log.com is down" (`infra/monitoring/pds-uptime.json`): `foto-log-pds-health` failing from 2+ regions, to the "foto-log alerts" channel |
| Alert policy | "pds.foto-log.com images are failing" (`infra/monitoring/pds-blob-uptime.json`): `foto-log-pds-blob` failing from 2+ regions, same channel |

Approximate cost: about $23/month (e2-small about $12, regional disk $6, in-use static IPv4 about $3.65, Cloud DNS zone $0.20, Cloud Storage for images about $0.02/GB, snapshots, backups and Litestream under $1 each, plus egress).

### Org policy exception

The organization's `constraints/compute.vmExternalIpAccess` denies external IPs on every VM. `foto-log-app` has a project-level policy allowing exactly one:

```yaml
constraint: constraints/compute.vmExternalIpAccess
listPolicy:
  allowedValues:
  - projects/foto-log-app/zones/us-central1-a/instances/foto-log-pds
```

Recreating the VM under another name or zone needs this list updated (`gcloud resource-manager org-policies set-policy … --project=foto-log-app`).

### Firewall

| Rule | Allows | From | To |
|---|---|---|---|
| `allow-pds-web` | tcp:80, tcp:443 | 0.0.0.0/0 | tag `pds` |
| `allow-pds-iap-ssh` | tcp:22 | 35.235.240.0/20 (IAP only) | tag `pds` |

The default network's `default-allow-ssh` (tcp:22) and `default-allow-rdp` (tcp:3389), both from 0.0.0.0/0 at priority 65534, were deleted on 2026-11-30, so SSH to any VM in the project goes through IAP. To recreate one: `gcloud compute firewall-rules create default-allow-ssh --network=default --allow=tcp:22 --source-ranges=0.0.0.0/0 --priority=65534 --project=foto-log-app`. `default-allow-icmp` and `default-allow-internal` remain.

## SSH

Only through IAP, with OS Login:

```sh
gcloud compute ssh foto-log-pds --project=foto-log-app --zone=us-central1-a --tunnel-through-iap
```

Ubuntu 24.04's guest agent logs `Failed to reload-or-restart sshd.service` on first boot (the unit is `ssh.service`), so OS Login only took effect after a reboot. gcloud's key (`~/.ssh/google_compute_engine`) has a passphrase; for non-interactive use it has to be in the agent (`ssh-add --apple-use-keychain ~/.ssh/google_compute_engine`).

## Configuration

`/pds/pds.env` (root, mode 600). Set by the installer, then changed for foto-log:

| Setting | Value |
|---|---|
| `PDS_HOSTNAME` | `pds.foto-log.com` |
| `PDS_SERVICE_HANDLE_DOMAINS` | `.foto-log.com` (handles are `name.foto-log.com`) |
| `PDS_INVITE_REQUIRED` | `true`, so accounts can only be made with a code, and only foto-log.com/signup hands them out (see [Signing up](#signing-up)) |
| `PDS_CONTACT_EMAIL_ADDRESS` | `abuse@foto-log.com` |
| `PDS_EMAIL_FROM_ADDRESS` | `no-reply@foto-log.com` |
| `PDS_EMAIL_SMTP_URL` | `smtps://resend:<key>@smtp.resend.com:465/`, the key from Secret Manager `resend_api_key` |
| `PDS_CRAWLERS` | `https://bsky.network` (empty during Phase 1; set and crawl requested 2026-11-30) |
| `PDS_BLOBSTORE_DISK_LOCATION` | `/pds/blocks`, the gcsfuse mount of `gs://foto-log-pds-blobs` |
| `PDS_BLOBSTORE_DISK_TMP_LOCATION` | `/pds/blobtmp`, on the local disk (uploads in progress) |
| `PDS_BLOB_UPLOAD_LIMIT` | `314572800` (installer default) |
| others | installer defaults: PLC `https://plc.directory`, Bluesky AppView and moderation service, rate limits on |

Branding, used by the sign-in and account pages and by the emails the PDS sends (otherwise they show Bluesky's logo and blue):

| Setting | Value |
|---|---|
| `PDS_SERVICE_NAME` | `Foto-log` |
| `PDS_LOGO_URL` | `https://foto-log.com/fotolog-logo.png` (the black square and "FOTO-LOG" wordmark, a PNG so email clients show it) |
| `PDS_HOME_URL` | `https://foto-log.com` |
| `PDS_PRIMARY_COLOR` | `#000000` |
| `PDS_SUPPORT_URL` | `https://foto-log.com/faq` |

The emails use the one logo for both the header logo and the small footer mark. If `public/fotolog-logo.png` moves, update `PDS_LOGO_URL`.

The terms and privacy pages are at https://foto-log.com/terms and https://foto-log.com/privacy (written in `content/terms.md` and `content/privacy.md`), which `PDS_TERMS_OF_SERVICE_URL` and `PDS_PRIVACY_POLICY_URL` are set to (2026-12-25). Apps show them from `com.atproto.server.describeServer`. Caddy's ACME email is `abuse@foto-log.com`.

After editing: `sudo systemctl restart pds`.

### Secrets

Copied from `pds.env` into Secret Manager without passing through a terminal or file. No service account has access to them, except the web app's to `pds-invite-key`.

| Secret | What |
|---|---|
| `pds-jwt-secret` | `PDS_JWT_SECRET` |
| `pds-admin-password` | `PDS_ADMIN_PASSWORD` (HTTP basic auth as `admin` for admin XRPC calls) |
| `pds-invite-key` | The [invite service](#the-invite-service)'s shared key, 32 random bytes, hex. The web app's runtime service account can read it (`PDS_INVITE_KEY`); the VM has its own copy at `/etc/foto-log-invite/key` |
| `pds-plc-rotation-key` | `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`, the rotation key for every account's DID. Losing it with the VM means accounts can't be moved; keep it |
| `pds-test-account-password` | password of the test account below |
| `resend_api_key` | Resend API key, used in `PDS_EMAIL_SMTP_URL` |
| `pds-backup-passphrase` | GPG passphrase for the nightly backups (also at `/root/.pds-backup-passphrase` on the VM) |

`pds.env` on the VM is the copy the PDS reads; if you rotate one there, add a new version here too. After rotating the admin password, also `sudo systemctl restart foto-log-invite`.

## Accounts and sign-up

### Signing up

People sign up at **foto-log.com/signup**. They pick a name (the handle `name.foto-log.com`), an email address and a password, and foto-log creates the account on the PDS for them:

1. As they type, the name is checked (`checkSignupHandle` in `lib/signup-server.ts`). It must be a valid handle label and not reserved (see [Handles and Fotolog names](#handles-and-fotolog-names)). It also can't be an existing handle on the PDS, a member's recorded handle, or another member's Fotolog name (or one held for a member who left).
2. On submit, the form checks the email and passwords, then applies a per-IP limit: 3 attempts an hour. IPs are stored only as a keyed hash, in `signup_attempt`.
3. `createPdsAccount` takes the `pds-signup` advisory lock, so one sign-up at a time can't overshoot the cap. Under the lock it:
   1. checks that sign-up is on and today's count is under the cap;
   2. checks the name again;
   3. gets a single-use invite code from the [invite service](#the-invite-service) on the PDS server, over the VPC, which calls `com.atproto.server.createInviteCode` with `useCount: 1`;
   4. calls `com.atproto.server.createAccount` with it.

   On success it records the account in `pds_signup`, with its email address and the refresh token createAccount returned (encrypted with `STORE_ENCRYPTION_KEY`). A refused or failed createAccount doesn't count, and its code is never used. Passwords, invite codes, tokens and the invite key are never logged.
4. The account's email has to be confirmed before it can use foto-log: see [Email confirmation](#email-confirmation). The person lands on /signup/confirm.
5. Once the email is confirmed, foto-log starts OAuth sign-in with the new handle filled in. The person enters their password once more on the PDS's sign-in page and lands on /welcome as usual.

### Email confirmation

Issue #123. New accounts made at /signup must confirm their email before going on (`lib/signup-confirm-server.ts`):

- **The PDS sends the email** (`com.atproto.server.requestEmailConfirmation`), right after createAccount, from `no-reply@foto-log.com` through Resend. It holds a code like `ABCDE-12345` that lasts 15 minutes; only the newest code works. The PDS's template has no link, so the person types the code into **/signup/confirm**, which calls `com.atproto.server.confirmEmail`. That sets the PDS's own "email confirmed" date, so Bluesky and other apps see the email as confirmed too.
- **The account's own session:** asking for a code, confirming and changing the address all need the account's session, not the admin password. So `pds_signup.session` keeps the refresh token createAccount returned, encrypted (context `pds-signup:<did>`), refreshed (and replaced) on each use. It's dropped, along with `pds_signup.email`, once the email is confirmed.
- **/signup/confirm** knows whose code it is from a signed cookie (`__Host-fotolog_signup`, 7 days) set after sign-up. It offers "Send a new code" (at most one a minute; the PDS also allows only 5 an hour and 15 a day) and "Wrong email address? Change it", which calls `com.atproto.server.updateEmail` (no code needed while the email is unconfirmed) and sends a code to the new address.
- **Sign-in is held back:** the OAuth callback checks `pds_signup` before anything else. For an account there whose email isn't confirmed, foto-log asks the PDS once more whether it's confirmed now (for example from the Bluesky app): first through the invite service's account-status path, then with the stored session. If it still isn't, or neither can tell, its new tokens are dropped, the cookie is set, and it goes to /signup/confirm. Accounts not in `pds_signup` (made before /signup, such as `flog` and `pdstest`) aren't held.
- **Existing accounts:** migration `0019` marks every account already in `pds_signup` as confirmed.
- **After a week:** every index tick (`/api/index-tick`, every 3 minutes) looks for accounts still unconfirmed 7 days after sign-up and asks the [invite service](#the-invite-service) to delete them from the PDS, then removes their `pds_signup` row. The name is free again at once: nothing holds it. The service checks with the PDS itself that the account is unconfirmed and at least 7 days old, so it won't delete anything else.
- **Admin page:** Admin → Sign-up → "Unconfirmed sign-ups" lists them with their email, when they signed up, when they'll be deleted, and a "Resend confirmation email" link (the same one-a-minute limit).
- **Known gap:** if the stored session stops working (for example the person reset their password on the PDS), /signup/confirm can't send codes. The person can still confirm from the Bluesky app (Settings → Account → Verify email). foto-log notices at their next sign-in, because the sign-in check asks the invite service's account-status path, which doesn't need the session.
- **Not atomic:** the invite service checks an account and then deletes it, so an account that confirms in the instant between the two would still be deleted. The PDS has no conditional delete. This only matters for an account confirming at the very moment, a week after sign-up, that the tick deletes it.

The PDS itself keeps `PDS_INVITE_REQUIRED=true`. Nobody can skip foto-log's cap by signing up on pds.foto-log.com directly, or in the Bluesky app, because only foto-log has codes.

### Daily cap and admin controls

The day runs midnight to midnight, New York time. Defaults: sign-up on, 20 a day. The admin page (**Admin → Sign-up**) shows today's count against the cap and has three buttons:

- "Allow 20 more today": raises only today's cap, by 20 each press.
- "Remove the daily limit" / "Restore the daily limit".
- "Turn sign-up off" / "Turn sign-up on".

The cap and the switches only cover new accounts on pds.foto-log.com, made at /signup. People with a Bluesky account, or one on any other PDS, sign in and join foto-log as before, uncapped, even when sign-up is off or full; the page says so. The switches live in the one-row table `signup_settings`, with who last changed them and when; each change is also logged ("Sign-up settings changed"). /signup tells people when sign-up is closed or today's sign-ups are full.

### The invite service

Minting invite codes needs the PDS admin password, which is full admin of the PDS (accounts, takedowns, every admin endpoint); the PDS has no narrower credential. So the web app doesn't hold it. A small service on the VM holds it instead, and does three things: mint a single-use code, delete an account that never confirmed its email, and report whether an account's email is confirmed.

- **Code:** [`infra/pds/invite-service/server.mjs`](../infra/pds/invite-service/server.mjs), plain Node with no dependencies, on Ubuntu's `nodejs` package (kept up to date by unattended-upgrades). On the VM: `/opt/foto-log-invite/server.mjs`, run by `foto-log-invite.service` ([`foto-log-invite.service`](../infra/pds/invite-service/foto-log-invite.service)).
- **Where:** `http://10.128.0.2:3001/_foto-log/invite`, the VM's internal address on the `default` VPC, reserved as the static internal address `foto-log-pds-internal`. It isn't on the internet: Caddy doesn't route to it, and no firewall rule lets outside traffic in on port 3001 (`default-allow-internal` lets in the VPC's own `10.128.0.0/9`). The web app reaches it through Cloud Run's Direct VPC egress (network `default`, subnet `default`, `private-ranges-only`), which it already uses for Cloud SQL. The traffic is plain HTTP inside the VPC, which Google encrypts between hosts; the signature protects the request either way.
- **Requests:** `POST` with a JSON body `{"nonce": "<random>"}` and two headers: `x-foto-log-timestamp` (Unix seconds) and `x-foto-log-signature`, the hex HMAC-SHA256 of `<timestamp>.<body>` with the shared key `pds-invite-key`. It refuses a bad signature, a timestamp more than 5 minutes off, or a nonce it has seen (401). Then it calls `com.atproto.server.createInviteCode` with `useCount: 1` on `http://127.0.0.1:3000` and returns `{"code": "…"}`. Nothing else is reachable through it.
- **Deleting unconfirmed accounts:** `POST /_foto-log/delete-unconfirmed`, signed the same way, with `{"nonce": "…", "did": "did:plc:…"}`. It asks the PDS (`com.atproto.admin.getAccountInfo`) about the account and deletes it (`com.atproto.admin.deleteAccount`) only if its email is unconfirmed and it was made at least `UNCONFIRMED_DAYS` (7) days ago. Otherwise it answers 409 (`Confirmed` or `TooNew`), or 404 (`AccountNotFound`) if the account is gone. That's distinct from the `NotFound` of an unknown path, so an older service can't look like a missing account. At most `DELETE_MAX_PER_DAY` (50) deletes in any 24 hours. Each delete is logged with its DID.
- **Account status:** `POST /_foto-log/account-status`, signed the same way, with `{"nonce": "…", "did": "…"}`, answers `{"emailConfirmed": true|false}` from `getAccountInfo` (or 404 `AccountNotFound`). It changes nothing. The sign-in check uses it, since it doesn't need the account's own session.
- **Its own limit:** 30 codes an hour and 200 in any 24 hours (`INVITE_MAX_PER_HOUR`, `INVITE_MAX_PER_DAY` in the unit), a second line behind foto-log's daily cap. It answers 429 past that, and /signup says something went wrong. The count is in memory, so a restart resets it. If the admin page's "Remove the daily limit" is meant for a busy day, raise these too.
- **Secrets on the VM:** the service reads `PDS_ADMIN_PASSWORD` from `/pds/pds.env`, and its key from `/etc/foto-log-invite/key` (root, mode 600). systemd copies both in as credentials when the service starts, so after changing either, `sudo systemctl restart foto-log-invite`; the service itself runs as the system user `foto-log-invite`, which can't read the originals, can't write anywhere, and can only talk to localhost and the `10.128.0.0/20` subnet (`IPAddressAllow`).
- **Logs:** each code minted, and each refusal, goes to the journal (`sudo journalctl -u foto-log-invite -n 20`), and from there to Cloud Logging. The codes themselves aren't logged.
- **Web app:** `lib/signup-server.ts` signs each request with `PDS_INVITE_KEY` (Secret Manager `pds-invite-key`) and sends it to the internal address (`PDS_INVITE_URL` overrides it). It uses a plain `fetch`, since `postToPds`'s SSRF guard refuses private addresses. Without it, /signup says sign-up isn't available, and the admin page says so too.

#### Setting it up

Needs Warren's OK: it changes the PDS VM and Cloud Run. Set up the service before deploying a web app that uses it, or sign-up is unavailable in between.

1. Make the key in Secret Manager and let the web app read it:

   ```sh
   openssl rand -hex 32 | tr -d '\n' | gcloud secrets create pds-invite-key --project=foto-log-app --data-file=-
   gcloud secrets add-iam-policy-binding pds-invite-key --project=foto-log-app \
     --member=serviceAccount:foto-log-web@foto-log-app.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
   ```

2. Keep the VM's internal address fixed, since the web app has it built in:

   ```sh
   gcloud compute addresses create foto-log-pds-internal --project=foto-log-app --region=us-central1 \
     --subnet=default --addresses=10.128.0.2
   ```

3. Copy the code to the VM and install it (from the repo root, on the Mac):

   ```sh
   gcloud compute scp infra/pds/invite-service/server.mjs infra/pds/invite-service/foto-log-invite.service \
     foto-log-pds:/tmp/ --project=foto-log-app --zone=us-central1-a --tunnel-through-iap
   gcloud secrets versions access latest --secret=pds-invite-key --project=foto-log-app | \
     gcloud compute ssh foto-log-pds --project=foto-log-app --zone=us-central1-a --tunnel-through-iap -- \
     'sudo install -d -m 700 /etc/foto-log-invite && sudo tee /etc/foto-log-invite/key >/dev/null && sudo chmod 600 /etc/foto-log-invite/key'
   ```

   Then on the VM:

   ```sh
   sudo apt-get install -y nodejs
   sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin foto-log-invite
   sudo install -d /opt/foto-log-invite
   sudo install -m 644 /tmp/server.mjs /opt/foto-log-invite/server.mjs
   sudo install -m 644 /tmp/foto-log-invite.service /etc/systemd/system/foto-log-invite.service
   sudo systemctl daemon-reload && sudo systemctl enable --now foto-log-invite
   sudo journalctl -u foto-log-invite -n 5   # "Listening on 10.128.0.2:3001"
   curl -s -X POST http://10.128.0.2:3001/_foto-log/invite   # {"error":"Unauthorized"}
   ```

4. Make sure Cloud Run has Direct VPC egress (it does, for Cloud SQL): `gcloud run services describe foto-log-web --region=us-central1 --project=foto-log-app --format=yaml | grep -A1 network-interfaces`. From the Mac, `curl -m 5 http://10.128.0.2:3001/` should time out, and `https://pds.foto-log.com/_foto-log/invite` should be the PDS's 404.
5. Deploy the web app with the key, and without the admin password:

   ```sh
   gcloud run services update foto-log-web --region=us-central1 --project=foto-log-app \
     --update-secrets=PDS_INVITE_KEY=pds-invite-key:latest --remove-secrets=PDS_ADMIN_PASSWORD
   gcloud secrets remove-iam-policy-binding pds-admin-password --project=foto-log-app \
     --member=serviceAccount:foto-log-web@foto-log-app.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
   ```

   (Skip the parts that say the secret or binding isn't there.)
6. Sign up a test account at foto-log.com/signup, check the admin page shows no warning, and check the journal shows one code minted.

To update the service: copy `server.mjs` again and `sudo systemctl restart foto-log-invite`. To rotate the key: add a new version of `pds-invite-key`, write it to `/etc/foto-log-invite/key` as in step 3, `sudo systemctl restart foto-log-invite`, then deploy the web app so it picks up `:latest`. Sign-ups fail between the two steps.

`pdsadmin update` doesn't touch the service, but it replaces `compose.yaml`; see [The Caddy image](#the-caddy-image). The Caddyfile isn't replaced.

### Other admin tools

Mint a code by hand from the Mac (the admin password stays out of the terminal):

```sh
curl -s -u "admin:$(gcloud secrets versions access latest --secret=pds-admin-password --project=foto-log-app)" \
  -H 'content-type: application/json' -X POST \
  https://pds.foto-log.com/xrpc/com.atproto.server.createInviteCode -d '{"useCount":1}'
```

or on the VM: `sudo pdsadmin create-invite-code`. `sudo pdsadmin help` lists the rest (account list, takedowns, password resets).

Test account: `pdstest.foto-log.com`, `did:plc:uhhurxxaphl5ryfiqkihjuza`, email `abuse@foto-log.com`, password in `pds-test-account-password`.

### Handles and Fotolog names

Handles on this PDS (`name.foto-log.com`) and Fotolog names (foto-log.com/@name) share one namespace:

- **Handle labels:** letters, digits and hyphens (not at either end), 3 to 18 characters (the PDS's own limits).
- **Fotolog names:** letters, digits and underscores, 3 to 32 characters.
- **Comparison:** labels are compared exactly, so a name with an underscore, or longer than 18 characters, can't clash with a handle.
- **Reserved words:** one list (`RESERVED` in `lib/fotolog-name.ts`) covers both. It holds foto-log's page names plus the host names under foto-log.com (`pds`, `mail`, `smtp`, `status`, `cdn`, `static`, `www`, `api`, `admin`, `abuse`, `noreply`/`no-reply`, `acme`). Reserved words also match with hyphens or underscores removed.
- **Automatic name:** at sign-in, a `name.foto-log.com` account without a Fotolog name gets `name` automatically, so its page is /@name and Settings shows the name as set. A label with a hyphen isn't a valid Fotolog name, so those accounts go by their handle.
- **Settings:** Settings refuses a Fotolog name whose `name.foto-log.com` already belongs to another account. It checks two sources: the PDS, through `com.atproto.identity.resolveHandle`, and foto-log's own record of members' handles. The PDS doesn't resolve deactivated accounts, so foto-log's record covers those, as long as they've signed in to foto-log once. If the PDS can't be reached, Settings refuses rather than guess. Gap: an account that deactivates before ever using foto-log could lose its name to someone else; the backstop then asks it to pick another handle.
- **Verified handle required:** an account on pds.foto-log.com (the session's audience) must have a verified handle at sign-in. Otherwise the sign-in fails, so the next check can't be skipped.
- **Handle changes:** when Jetstream reports that a member changed their handle to a clashing `name.foto-log.com`, all their sessions end. The sign-in check then keeps them out.
- **Backstop:** if a new `name.foto-log.com` account signs in while `name` is another member's Fotolog name, or held for a member who left, foto-log doesn't sign it in. It ends its session and shows /signup/taken, which asks the person to change their handle (in the Bluesky app: Settings → Account → Handle). The sign-up name check is meant to prevent this.

The PDS doesn't email new accounts on its own. The confirmation email goes out when an app asks for it: foto-log asks right after sign-up (see [Email confirmation](#email-confirmation)), and in Bluesky it's Settings → Account → Verify email.

### Deleting an account

Issue #121. A member whose account is on pds.foto-log.com (their DID document's PDS) can delete the account itself from Settings → Delete, not only their foto-log (`lib/pds-account-delete-server.ts`). Accounts on Bluesky or other PDSes see no change.

- **The PDS's own flow, no admin rights:** `com.atproto.server.requestAccountDelete` emails a code (like `ABCDE-12345`, 15 minutes, newest only) to the account's address, then `com.atproto.server.deleteAccount` takes the DID, the password and the code.
- **Why the password:** the PDS refuses `requestAccountDelete` to every OAuth session ("OAuth credentials are not supported for this endpoint"), whatever its scope, so no scope foto-log could ask for would cover it. Instead the person types their password; foto-log makes a short session with `createSession`, asks for the code with it, and ends it with `deleteSession`. `deleteAccount` needs the password anyway. Passwords are never stored or logged. An account with email two-factor sign-in can't make that session, and is told to turn it off first.
- **Order:** foto-log checks the password (another short session), then runs the usual delete with the repository records always included (records, member row, sessions, tokens), then calls `deleteAccount`. The code can't be checked without using it up. If `deleteAccount` fails (wrong or expired code, PDS down), the foto-log is already gone: /goodbye says the account wasn't deleted and why, and a signed cookie (`fotolog_pds_delete`, one day) lets that browser ask for a new code and try again without signing in, as long as the foto-log is still closed. Signing in to foto-log again reopens it, so the retry is refused and the member goes through Settings → Delete again.
- **Fotolog name:** usually held for 90 days. Once the account is deleted, the hold is released (`releaseHeldName`): the DID can't come back to reclaim it, and the PDS frees `name.foto-log.com`, whose next owner would otherwise be kept out by the hold. If the PDS step fails, the hold stays.
- **What the PDS removes:** the account, its repository and handle, and an `#account` event (deleted) to the relay, so the handle no longer resolves and it can't sign in anywhere. Its blobs go too: with the disk blob store, the PDS deletes the account's folder under `/pds/blocks`, so its objects in `gs://foto-log-pds-blobs` go into the bucket's 7-day soft delete (see [Images in Cloud Storage](#images-in-cloud-storage)). The `pds_signup` row stays, so the day's sign-up count is unchanged.
- **Keeping photos:** the page suggests moving to another PDS first (FAQ, "Can I move my account?") and then deleting only the foto-log.

### "Invalid handle" on new accounts

Before the wildcard certificate (2026-11-30), each handle got its certificate on demand on the first HTTPS request, which was after Bluesky's AppView checked it, so new accounts showed as "invalid handle" (this happened to `flog.foto-log.com`). The wildcard certificate is there before an account exists, so this shouldn't happen any more. If a handle still shows as invalid, re-save the same handle to send a fresh identity event through the relay:

```sh
curl -s -u "admin:$(gcloud secrets versions access latest --secret=pds-admin-password --project=foto-log-app)" \
  -H 'content-type: application/json' -X POST \
  https://pds.foto-log.com/xrpc/com.atproto.admin.updateAccountHandle \
  -d '{"did":"did:plc:…","handle":"name.foto-log.com"}'
```

## Checks (2026-11-30)

- `/xrpc/_health`: `{"version":"0.4.5069",…}`.
- `describeServer`: `did:web:pds.foto-log.com`, `availableUserDomains: [".foto-log.com"]`, `inviteCodeRequired: true`, contact `abuse@foto-log.com`.
- `/.well-known/oauth-authorization-server`: issuer `https://pds.foto-log.com`, `prompt_values_supported: none, login, consent, select_account, create`.
- PLC: the test account's DID document points at `https://pds.foto-log.com` with handle `at://pdstest.foto-log.com`.
- Email: `requestEmailConfirmation` for the test account returned 200, and the confirmation email arrived at `abuse@foto-log.com` (sent through Resend from `no-reply@foto-log.com`).

## HTTPS for handles

`/pds/caddy/etc/caddy/Caddyfile` has two sites:

- `*.foto-log.com`: one wildcard certificate from Let's Encrypt, issued with the DNS-01 challenge. Caddy writes the challenge TXT record at `_acme-challenge.acme.foto-log.com` (`dns_challenge_override_domain`) in the Cloud DNS zone `foto-log-acme`, using the VM's service account (application default credentials from the metadata server). Let's Encrypt follows Route 53's CNAME from `_acme-challenge.foto-log.com` to it. Caddy renews it on its own about 30 days before it expires (certificates last 90 days); first issued 2026-11-30, expires 2027-02-28. A name without an account gets the certificate and a 404 from the PDS.
- `pds.foto-log.com, *.pds.foto-log.com`: on-demand certificates, as the installer set up. Caddy asks the PDS (`/tls-check`) first, so it only gets certificates for the PDS itself and existing accounts.

Earlier versions are next to it: `Caddyfile.phase1` (installer's) and `Caddyfile.ondemand` (on-demand for `*.foto-log.com`). After editing: `sudo docker restart caddy`.

To check: `echo | openssl s_client -connect any-name.foto-log.com:443 -servername any-name.foto-log.com 2>/dev/null | openssl x509 -noout -subject -enddate` shows `CN=*.foto-log.com`.

### The Caddy image

The stock `caddy` image has no DNS providers, so `/pds/caddy-build/Dockerfile` builds `foto-log/caddy-gcdns:2.11.9`: Caddy v2.11.9 built with xcaddy with `github.com/caddy-dns/googleclouddns@v1.1.0`. `compose.yaml` uses it, with the label `com.centurylinklabs.watchtower.enable: "false"` so Watchtower doesn't swap it back to stock Caddy (it updates the other images as before). The installer's version is `compose.yaml.stock`.

The final stage runs `apk upgrade --no-cache`, so a build picks up Alpine security fixes that the base image doesn't have yet (added 2026-12-22; the earlier Dockerfile is next to it as `Dockerfile.2026-11-30`).

Caddy therefore doesn't update itself. To move to a new release, change the version in all three places in the Dockerfile (both `FROM` lines and `xcaddy build`). To pick up security fixes in Go or Alpine, rebuild even if the Caddy version is the same. Either way, keep the running image for rollback, then build with `--pull --no-cache`, so neither the base images nor the `apk upgrade` layer comes from an old cache:

```sh
sudo docker tag foto-log/caddy-gcdns:<running version> foto-log/caddy-gcdns:<running version>-prev
cd /pds/caddy-build && sudo docker build --pull --no-cache -t foto-log/caddy-gcdns:<version> .
# check the config with the new image
sudo docker run --rm -v /pds/caddy/etc/caddy:/etc/caddy:ro foto-log/caddy-gcdns:<version> caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
# set the new tag in /pds/compose.yaml if the version changed, then
sudo docker compose -f /pds/compose.yaml up -d --no-deps caddy
```

To roll back, tag the `-prev` image with the name `compose.yaml` uses and run the last command again.

The build takes about 15 minutes on the e2-small. `pdsadmin update` downloads a fresh `compose.yaml` from the PDS repo, which would put stock Caddy back and break the wildcard certificate: after running it, restore the `caddy` image and label.

## Images in Cloud Storage

Since 2026-11-30, blobs (photos, avatars, page images) are stored in `gs://foto-log-pds-blobs`, not on the VM's disk. The PDS still uses its disk blob store: `/pds/blocks` is the bucket mounted with [gcsfuse](https://cloud.google.com/storage/docs/gcsfuse-quickstart-mount-bucket) (from Google's apt repo, `gcsfuse-noble`), using the VM's service account, so there are no keys.

- Layout, one folder per account: `<did>/<cid>` (for example `did:plc:hhecyqmyvil56ejmadyuavc6/bafkrei…`), and `quarantine/<did>/<cid>` for taken-down blobs. Uploads in progress stay on the local disk in `/pds/blobtmp` until the record that uses them is saved.
- Mount: `/etc/fstab` line `foto-log-pds-blobs /pds/blocks gcsfuse rw,_netdev,allow_other,implicit_dirs,file_mode=644,dir_mode=755,…` (systemd unit `pds-blocks.mount`). `pds.service` has a drop-in (`/etc/systemd/system/pds.service.d/blobs-mount.conf`) that requires the mount, so the PDS never starts on an empty folder. Tested with a reboot.
- Deleted blobs: gcsfuse deletes the exact object version, so a deleted blob doesn't become a noncurrent version. It goes to the bucket's soft delete for 7 days (the Cloud Storage default), where `gcloud storage ls --soft-deleted` lists it and `gcloud storage restore` brings it back. That's the recovery window, and also how long a photo a member deletes is kept. Versioning (noncurrent versions kept 30 days) covers objects that are overwritten, which the PDS doesn't normally do.
- Why not the PDS's built-in S3 blob store: it needs an HMAC key, and the organization's `constraints/iam.disableServiceAccountKeyCreation` policy forbids service account keys. It would also rely on S3's bulk `DeleteObjects`, which Cloud Storage's S3 API doesn't support.
- Rollback: the disk copy from before the move is in `/pds/blocks.disk-rollback`. Delete it after 2026-12-07 if nothing's gone wrong. To go back to blobs on disk:
  1. `sudo systemctl stop pds`.
  2. Copy any blobs added since the move from the bucket into `/pds/blocks.disk-rollback` (`sudo gcloud storage rsync -r gs://foto-log-pds-blobs /pds/blocks.disk-rollback`).
  3. `sudo umount /pds/blocks`, comment out the `foto-log-pds-blobs` line in `/etc/fstab`, and delete the drop-in `/etc/systemd/system/pds.service.d/blobs-mount.conf`. Otherwise `pds.service` still requires the mount and won't start, or systemd mounts the bucket again.
  4. `sudo systemctl daemon-reload`, then `sudo rmdir /pds/blocks && sudo mv /pds/blocks.disk-rollback /pds/blocks`.
  5. Remove `PDS_BLOBSTORE_DISK_TMP_LOCATION` from `pds.env` if you like (it can stay), `sudo systemctl start pds`, and check that a known image loads with `com.atproto.sync.getBlob`.

### Monitoring the image mount

If gcsfuse dies or hangs, the PDS keeps answering `/xrpc/_health` but can't read or save images. Three things cover that:

- **Canary image.** The test account has a record `com.foto-log.blobtest/canary` (`at://did:plc:uhhurxxaphl5ryfiqkihjuza/com.foto-log.blobtest/canary`) holding a 4×4 black PNG, blob `bafkreigwgjn5estgcqpjxziy2mbykl5lcdjzzo7z5uqxmxgx45y5kh6fym`. Don't delete it: the uptime check and the watchdog read it. Nothing on foto-log.com or Bluesky displays that collection.
- **Uptime check and alert.** `foto-log-pds-blob` fetches `https://pds.foto-log.com/xrpc/com.atproto.sync.getBlob?did=did:plc:uhhurxxaphl5ryfiqkihjuza&cid=bafkreigwgjn5estgcqpjxziy2mbykl5lcdjzzo7z5uqxmxgx45y5kh6fym` every 5 minutes. The alert "pds.foto-log.com images are failing" fires when it fails from 2+ regions. Both PDS alert filters select their own check by `check_id`, so an image failure doesn't also raise "pds.foto-log.com is down".
- **Watchdog.** `/usr/local/sbin/pds-blobs-watchdog`, run every minute by `pds-blobs-watchdog.timer` (first run 3 minutes after boot). It checks that `/pds/blocks` is mounted and that the canary can be stat'ed and read within 15 seconds. If not, it:
  1. stops the PDS;
  2. stops the mount unit, lazily unmounts and kills any stuck gcsfuse;
  3. starts `pds-blocks.mount` again and, if the canary reads, starts the PDS.

  It mounts through systemd on purpose: gcsfuse started from the watchdog's own oneshot service would be killed when the service ends. Backoff: at most one repair every 10 minutes, and after 5 failed repairs in a row it stops trying. If a remount fails, it leaves the PDS stopped rather than run it on an empty folder; the uptime checks then alert. State is in `/var/lib/pds-blobs-watchdog`. To re-arm after giving up, delete `failures` there.

  Tested 2026-11-30 by killing gcsfuse: `getBlob` returned 500, the watchdog remounted on its next run, and it returned 200 again about 90 seconds after the kill. The outage was shorter than the 5-minute check period, so the alert didn't fire.
- **Logs.** The watchdog writes to the journal (`sudo journalctl -u pds-blobs-watchdog -n 20`), which the Ops Agent ships to Cloud Logging (see [Logs](#logs)). The uptime checks are what alert.

## Logs

The Google Cloud Ops Agent (installed 2026-11-30 with Google's `add-google-cloud-ops-agent-repo.sh --also-install`) sends the VM's logs to Cloud Logging, using the VM's service account (`roles/logging.logWriter`, `roles/monitoring.metricWriter`). Its config is `/etc/google-cloud-ops-agent/config.yaml`, a copy of [`infra/pds/ops-agent-config.yaml`](../infra/pds/ops-agent-config.yaml); the agent's default is kept next to it as `config.yaml.default`.

- **System log** (`logName` `syslog`): everything in `/var/log/syslog`, which includes the journal. That covers the watchdog, backups (`pds-backup`), gcsfuse, sshd and unattended-upgrades. In Logs Explorer: `resource.type="gce_instance" logName:"syslog" "pds-blobs-watchdog"`.
- **Containers** (`logName` `docker`): the JSON logs of `pds`, `caddy` and `watchtower` from `/var/lib/docker/containers/*/*-json.log`, parsed into fields (`jsonPayload.req.url`, `jsonPayload.res.statusCode`, `jsonPayload.msg`, …). Example: `resource.type="gce_instance" logName:"docker" jsonPayload.level>=50` for PDS errors.
- **Secrets stripped.** The PDS logs request headers on some lines, including `Authorization: Bearer …` access tokens. The `strip_secrets` processor removes `authorization`, `cookie` and `dpop` request headers before anything is sent. Tested with an authenticated request: it arrived in Cloud Logging without the header, and no entry contains "Bearer". The local Docker logs on the VM still have them, readable by root only.
- **Host metrics** (CPU, memory, disk) go to Cloud Monitoring as `agent.googleapis.com/*`.

The agent reads files from where they end, so logs from before 22:30 UTC on 2026-11-30 aren't in Cloud Logging. Its own repo, `google-cloud-ops-agent-noble-all` on packages.cloud.google.com, isn't in unattended-upgrades: update it with `sudo apt-get install --only-upgrade google-cloud-ops-agent`.

### Updates for gcsfuse

Ubuntu's `unattended-upgrades` is on (daily security updates). `/etc/apt/apt.conf.d/52unattended-gcsfuse` adds Google's gcsfuse repo (`origin=gcsfuse-noble,codename=gcsfuse-noble`), so gcsfuse is upgraded automatically too. A running mount keeps using the old binary, so between 08:30 and 09:00 UTC, after the backup and the snapshot, the watchdog checks whether the running gcsfuse's binary has been replaced. If it has, it remounts, which restarts the PDS for a few seconds.

## Backups

Three layers, from most to least recent. Members' photos aren't in any of them: they're in the blobs bucket (see [Images in Cloud Storage](#images-in-cloud-storage)).

| What | Copies | How often | Kept | Where |
|---|---|---|---|---|
| Litestream | every SQLite database | about every second | 3 days of point-in-time history | `gs://foto-log-pds-litestream/pds/` |
| `pds-keys-backup` | each account's signing keys | within 2 minutes of a new account | 30 days | `gs://foto-log-pds-backups/keys/` |
| `pds-backup` | databases, keys and config | nightly | 30 days | `gs://foto-log-pds-backups/daily/` |

All three keep a deleted account's data for 30 days at most (Litestream through `pds-litestream-prune`, below).

Plus the daily disk snapshot (see [Resources](#resources)). If the disk is lost, Litestream and the key uploads mean losing seconds of data instead of up to a day.

Two alerts:

- "pds.foto-log.com backups are failing" ([`infra/monitoring/pds-backups.json`](../infra/monitoring/pds-backups.json)) emails right away when Litestream exits, or when `pds-keys-backup`, `pds-backup` or `pds-litestream-prune` fails. At most one email an hour.
- "pds.foto-log.com Litestream keeps failing" ([`infra/monitoring/pds-litestream.json`](../infra/monitoring/pds-litestream.json)) emails once when Litestream has logged errors in every 5-minute window for 10 minutes, and again when it recovers. It counts them with the log-based metric `pds-litestream-errors`, made with `gcloud logging metrics create pds-litestream-errors --project=foto-log-app --log-filter='resource.type="gce_instance" AND logName="projects/foto-log-app/logs/syslog" AND jsonPayload.message:"litestream[" AND jsonPayload.message:"level=ERROR"'`. A single error doesn't count: on 2026-12-27 at 10:55 UTC, Cloud Storage returned one 503, Litestream retried a second later, and the old alert emailed about it.

Each upload has a deadline (`curl --max-time`), and `pds-keys-backup.service` has `TimeoutStartSec=100`, so a stuck run fails instead of hanging.

### Litestream

[Litestream](https://litestream.io) 0.5.21, installed 2026-12-25 from the release's `.deb` (`litestream-0.5.21-linux-x86_64.deb`, SHA-256 checked against the release's `checksums.txt`). It runs as `litestream.service` (the package's unit, `Restart=always`) with `/etc/litestream.yml`, a copy of [`infra/pds/litestream.yml`](../infra/pds/litestream.yml):

- `account.sqlite`, `sequencer.sqlite` and `did_cache.sqlite` by path.
- Every `actors/<prefix>/<did>/store.sqlite` through a `dir` entry with `recursive` and `watch`, so a new account's database is picked up within seconds, without a restart. Tested with a scratch directory and its own config: a database created after Litestream started was replicated and restored about 3 seconds later.
- It doesn't scan `/pds` as a whole, so it never walks the gcsfuse mount at `/pds/blocks`.
- Daily snapshots, 3 days of history (`snapshot.retention: 72h`). The nightly backups keep 30.

The PDS (0.7.1 in December 2026) opens its databases in WAL mode and leaves checkpoints to SQLite, which is what Litestream needs. Litestream isn't encrypted on the client (0.5 dropped `age` encryption), so the bucket holds the databases as they are, including password hashes and sessions: it's private, with public access prevention, and only the VM's service account and project owners can read it. It doesn't hold `pds.env`, so no PDS secrets.

When an account is deleted, its folder disappears and Litestream stops replicating it, but it leaves that account's files in the bucket and stops applying retention to them. `/usr/local/sbin/pds-litestream-prune` ([`infra/pds/pds-litestream-prune`](../infra/pds/pds-litestream-prune)), run daily at 09:15 UTC by `pds-litestream-prune.timer`, deletes them once the folder has been gone for 30 days, like the nightly backups (then 7 more days in soft delete), as the privacy policy's "rolling schedule" promises. It keeps the date it first saw each one missing in `/var/lib/pds-litestream-prune/missing`, and stops without deleting anything if `/pds` isn't there or the listing fails. Tested 2026-12-25 with a fake account folder in the bucket: recorded as missing on the first run, deleted once its date was moved back 31 days.

The service account can delete Litestream's files (Litestream deletes old ones itself). The nightly backups stay create-only, so a compromised VM can damage the continuous copies but not the 30 days of nightly ones.

Check it with `sudo journalctl -u litestream -n 20` and `sudo litestream databases`. It doesn't need restarting when the PDS restarts. Upgrade by installing a newer `.deb` and `sudo systemctl restart litestream`.

Tested 2026-12-25: restored `account.sqlite` and the test account's `store.sqlite` to a temporary folder. Both passed `pragma integrity_check`, the account count matched (10) and the repository's `rev` matched production.

### Signing keys

Each account folder has two small files next to `store.sqlite`, `key` (the repository signing key) and `kem_key`. They aren't SQLite, so Litestream doesn't copy them. Until 2026-12-25 the nightly backup didn't copy them either; only the disk snapshot had them. Without `key` an account can't publish anything until its signing key is rotated through PLC with the PDS's rotation key.

- `/usr/local/sbin/pds-keys-backup` ([`infra/pds/pds-keys-backup`](../infra/pds/pds-keys-backup)), run every 2 minutes by `pds-keys-backup.timer`. If any key file changed since its last upload (it keeps a checksum in `/var/lib/pds-keys-backup/last`), it tars all of them, encrypts the tar like the nightly backup and uploads it as `gs://foto-log-pds-backups/keys/pds-keys-<UTC timestamp>.tar.gz.gpg`. Otherwise it does nothing. It only uploads when accounts are added, so a quiet month can leave no file there younger than 30 days; the nightly backup has the keys too.
- `pds-backup` now copies them as well.

Tested 2026-12-25: both the first key upload and a nightly backup decrypted with the passphrase and held all 20 key files on disk.

### Nightly backup

`/usr/local/sbin/pds-backup` ([`infra/pds/pds-backup`](../infra/pds/pds-backup)), run by `pds-backup.timer` every night at 07:30 UTC (up to 10 minutes later), before the 08:00 snapshot:

1. Copies every SQLite database under `/pds` (`account`, `sequencer`, `did_cache` and each `actors/*/<did>/store.sqlite`) with `sqlite3 .backup`, which is consistent while the PDS runs, and each account's `key` and `kem_key`. Also copies `pds.env`, `compose.yaml`, the Caddyfile and `caddy-build/`. Not the blobs: they're in the blobs bucket (see the restore steps).
2. Tars and encrypts it with GPG (AES-256) using a passphrase. The passphrase is in Secret Manager as `pds-backup-passphrase`, with a copy at `/root/.pds-backup-passphrase` (mode 600) for the job.
3. Uploads it as `gs://foto-log-pds-backups/daily/pds-<UTC timestamp>.tar.gz.gpg` through the Cloud Storage JSON API with `ifGenerationMatch=0`, because `gcloud storage cp` also needs read access.

Check the last run with `sudo journalctl -u pds-backup.service -n 5`. Run one now with `sudo systemctl start pds-backup.service`. The backup contains `pds.env`, so it holds the PDS's secrets; it's encrypted, and the bucket is private.

### Restore

Tested 2026-11-30:

1. Made a temporary VM from a snapshot of the boot disk, with no external IP or service account, so it couldn't reach the network.
2. Stopped the PDS on it and moved `/pds` aside.
3. Decrypted the latest backup into a fresh `/pds`:

   ```sh
   gpg --batch --pinentry-mode loopback --passphrase-file KEY -d pds-….tar.gz.gpg | tar -C /pds -xzf -
   ```

4. Emptied `PDS_CRAWLERS` and started the PDS.

On the restored copy, the test account's repository had the same head as production and its password worked. The temporary VM and snapshot were deleted afterwards.

To restore for real, start from the latest nightly backup, then bring the databases and keys up to date:

1. On the VM you're restoring to (if it already runs the PDS, as after restoring a snapshot), stop everything that writes to `/pds` or restarts the PDS, and keep it stopped until the last step. Timers first, so they can't start a job, then any job already running, then the PDS and Litestream:

   ```sh
   sudo systemctl stop pds-blobs-watchdog.timer pds-keys-backup.timer pds-litestream-prune.timer pds-backup.timer
   sudo systemctl stop pds-blobs-watchdog.service pds-keys-backup.service pds-litestream-prune.service pds-backup.service
   sudo systemctl stop pds litestream
   ```

   The watchdog would otherwise start the PDS again after a mount repair. On a new VM, install the Litestream package now (as in [Litestream](#litestream)), for `litestream restore` in step 4, and stop its service right away (`sudo systemctl disable --now litestream`) until step 7 configures it.
2. Download the backup with an owner account: `gcloud storage cp gs://foto-log-pds-backups/daily/… .`.
3. Get the passphrase from `pds-backup-passphrase`. Decrypt the backup into `/pds` on the VM, or on a new one built as in this doc, then `sudo chmod 700 /pds`: the PDS keeps it private, and backups made before 2026-12-26 record it as 755. That gives `pds.env`, the config, every account's keys and a day-old copy of the databases.
4. Replace the databases with Litestream's copies, which are seconds old. As root, with credentials that can read `gs://foto-log-pds-litestream`. Each database is restored to a temporary file and moved into place only if the restore worked, so the nightly copy from step 3 stays wherever Litestream has nothing better. The accounts come from the restored `account.sqlite`, not from the bucket, which also has accounts deleted in the last 30 days.

   ```sh
   set -euo pipefail
   umask 077
   B=gs://foto-log-pds-litestream/pds
   TS=""   # for a point in time in the last 3 days: TS="-timestamp 2026-12-25T12:00:00Z"
   put() {  # put <local path> <replica url>: restore to a temp file, then replace the database
     rm -f "$1.restoring"
     litestream restore $TS -o "$1.restoring" "$2" || return 1
     rm -f "$1-wal" "$1-shm"
     mv "$1.restoring" "$1"
   }
   for db in account sequencer did_cache; do
     put /pds/$db.sqlite $B/$db.sqlite
   done
   sqlite3 -readonly /pds/account.sqlite "select did from actor" > /root/restore-dids.txt
   [ -s /root/restore-dids.txt ] || { echo "no accounts in account.sqlite"; exit 1; }
   fails=0
   while read -r did; do
     dir="/pds/actors/$(printf '%s' "$did" | sha256sum | cut -c1-2)/$did"   # the PDS's own layout
     mkdir -p "$dir"
     put "$dir/store.sqlite" "$B/actors/${dir#/pds/actors/}/store.sqlite" || { echo "NOT RESTORED: $did"; fails=$((fails+1)); }
   done < /root/restore-dids.txt
   echo "$(wc -l < /root/restore-dids.txt) accounts, $fails not restored from Litestream"
   ```

   With the latest state (`TS` empty), `NOT RESTORED` should never appear: stop and find out why before going on. With a timestamp, Litestream refuses a database that has no backup at or before that moment, such as an account idle since before Litestream's 3-day window; those keep the nightly copy, which is then the newer one anyway. An account that's in `account.sqlite` but has neither copy (made after the nightly backup, and its restore failed) needs Litestream fixed before the PDS starts. A folder whose name isn't on that list belongs to a deleted account: move it out of `/pds/actors`.
5. Keys for accounts made since the nightly backup: if the newest file in `gs://foto-log-pds-backups/keys/` is newer than the nightly backup you used, decrypt it over `/pds` (`… | tar -C /pds -xzf -`). If it's older, or there's none, keep the nightly backup's keys: an older archive could replace a newer key. Then check that every account has both files: `for d in /pds/actors/*/*/; do [ -s "$d/key" ] && [ -s "$d/kem_key" ] || echo "missing keys: $d"; done` should print nothing. An account still missing `key` needs its signing key rotated through PLC with the rotation key in `pds.env`.
6. Blobs aren't in the backup; they're in `gs://foto-log-pds-blobs`. Before starting the PDS, set up the mount as in [Images in Cloud Storage](#images-in-cloud-storage):
   - install gcsfuse;
   - add the fstab line and create `/pds/blocks` and `/pds/blobtmp`;
   - add the `blobs-mount.conf` drop-in, then run `systemctl daemon-reload` and `mount /pds/blocks`.

   The VM needs to run as a service account with `roles/storage.objectAdmin` and `roles/storage.legacyBucketReader` on the bucket, and the same roles as today on the backup and Litestream buckets. On a new VM, also add it to the org policy exception.
7. On a new VM, set the backups up again, because the nightly backup holds only `/pds`: write the passphrase from Secret Manager to `/root/.pds-backup-passphrase` (mode 600); install Litestream as in [Litestream](#litestream) with [`infra/pds/litestream.yml`](../infra/pds/litestream.yml) as `/etc/litestream.yml`; install `infra/pds/pds-backup`, `pds-keys-backup` and `pds-litestream-prune` in `/usr/local/sbin` (mode 755) and their `.service` and `.timer` files from `infra/pds/` in `/etc/systemd/system`; `systemctl daemon-reload`, then `systemctl enable pds-backup.timer pds-keys-backup.timer pds-litestream-prune.timer litestream`. The image watchdog isn't in the repo yet: set it up as described in [Monitoring the image mount](#monitoring-the-image-mount).
8. Start the PDS, then `litestream` and the timers stopped in step 1. Check that `/xrpc/_health` is ok and that a known image loads through `com.atproto.sync.getBlob`, for example `?did=did:plc:hhecyqmyvil56ejmadyuavc6&cid=bafkreiei5yoixa2smvxprtvqrjoqdyrim4hhj3drymuzuhcfsugik57wdq`. Then run `systemctl start pds-keys-backup pds-backup` and check that each logs `uploaded`, and that `journalctl -u litestream` shows no errors, before treating the restore as done.

Caddy will get new certificates.

## Regional disk

The boot disk moved from the zonal `foto-log-pds` to the regional `foto-log-pds-r` on 2026-12-25. The PDS was down from 05:27:40 to about 05:31 UTC. A regional disk can be a boot disk, but only made from a snapshot, and it attaches to one VM at a time ([Google's docs](https://docs.cloud.google.com/compute/docs/disks/regional-persistent-disk)). The VM itself stays in `us-central1-a`. Since Litestream, a new VM restored from Cloud Storage is another way back after a zone outage, losing seconds of data; the regional disk is faster and keeps the exact disk, but neither is automatic.

What was done, with an owner account (`P=--project=foto-log-app`), so it can be repeated:

1. On the VM, `sudo systemctl stop pds-blobs-watchdog.timer pds-keys-backup.timer pds litestream`, then `gcloud compute instances stop foto-log-pds --zone=us-central1-a $P`.
2. `gcloud compute snapshots create foto-log-pds-pre-regional --source-disk=foto-log-pds --source-disk-zone=us-central1-a --storage-location=us-central1 $P` (about 90 seconds).
3. `gcloud compute disks create foto-log-pds-r --region=us-central1 --replica-zones=us-central1-a,us-central1-b --type=pd-balanced --size=30GB --source-snapshot=foto-log-pds-pre-regional $P`. The snapshot carries the guest OS features, such as UEFI.
4. `gcloud compute instances detach-disk foto-log-pds --disk=foto-log-pds --zone=us-central1-a $P`, then `gcloud compute instances attach-disk foto-log-pds --disk=foto-log-pds-r --disk-scope=regional --boot --device-name=foto-log-pds --zone=us-central1-a $P`.
5. `gcloud compute disks add-resource-policies foto-log-pds-r --region=us-central1 --resource-policies=foto-log-pds-daily $P`.
6. `gcloud compute instances start foto-log-pds --zone=us-central1-a $P`. Every service came back on its own (the timers stopped in step 1 are enabled, so they start at boot). `/xrpc/_health` and a known image returned 200, Litestream logged no errors.

Rollback: the old zonal disk `foto-log-pds` (detached) and the snapshot `foto-log-pds-pre-regional` are kept until 2027-01-01. To go back, stop the VM, swap the disks the other way and start it; data written since the move would have to come from Litestream. After that date, delete both (`gcloud compute disks delete foto-log-pds --zone=us-central1-a`, `gcloud compute snapshots delete foto-log-pds-pre-regional`).

If `us-central1-a` goes down: create a VM in `us-central1-b` with the same name, service account, scopes, network tag and Shielded VM settings, booting from `foto-log-pds-r` (`gcloud compute instances attach-disk … --force-attach` if the old VM still holds it), and give it both of the old VM's addresses. They're regional, but a stopped VM in a failed zone still holds them, so first turn off its deletion protection and delete it, keeping the disk: `gcloud compute instances update foto-log-pds --zone=us-central1-a --no-deletion-protection`, then `gcloud compute instances delete foto-log-pds --zone=us-central1-a --keep-disks=all`. Create the new one with `--address=foto-log-pds-ip` (the external `35.223.75.163`) and `--private-network-ip=foto-log-pds-internal` (`10.128.0.2`). The internal address matters: the invite service listens only on `10.128.0.2`, and foto-log.com's sign-up calls it there (see [The invite service](#the-invite-service)), so with any other address sign-ups break even though the PDS looks healthy. The org policy exception lists the VM by zone, so add `projects/foto-log-app/zones/us-central1-b/instances/foto-log-pds` first (see [Org policy exception](#org-policy-exception)).

## Still to do

1. **IPv6.** The default subnet isn't dual-stack.
