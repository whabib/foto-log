# PDS (pds.foto-log.com)

foto-log's own ATProto PDS, so people can get an account (and a `name.foto-log.com` handle) hosted by foto-log instead of Bluesky. Set up 2026-11-30 in two phases: Phase 1, one invite-only PDS on a small VM at `https://pds.foto-log.com`; Phase 2, `name.foto-log.com` handles, announcing it to Bluesky's relay, and backups. It's still invite-only. What's left is at the end.

It runs the stock [bluesky-social/pds](https://github.com/bluesky-social/pds) installer: Docker Compose with `caddy` (TLS), `pds` (`ghcr.io/bluesky-social/pds:0.4`) and `watchtower` (updates the images nightly).

## Resources

All in project `foto-log-app`.

| Resource | Name / value |
|---|---|
| VM | `foto-log-pds`, zone `us-central1-a`, e2-small (2 shared vCPU, 2 GB), Ubuntu 24.04 LTS (amd64), Shielded VM (secure boot, vTPM, integrity monitoring), deletion protection on, OS Login, network tag `pds` |
| Boot disk | `foto-log-pds`, 30 GB pd-balanced. Everything lives on it, including `/pds` (repos, blobs, SQLite) |
| Static IP | `foto-log-pds-ip` (regional, us-central1): `35.223.75.163`. IPv4 only: the default subnet isn't dual-stack |
| Service account | `foto-log-pds@foto-log-app.iam.gserviceaccount.com`, only `roles/logging.logWriter` and `roles/monitoring.metricWriter` on the project and `roles/storage.objectCreator` on the backups bucket (scope `cloud-platform`, limited by IAM). It can't read any secrets |
| Snapshots | Schedule `foto-log-pds-daily` on the boot disk: daily at 08:00 UTC, kept 7 days, stored in us-central1, kept if the disk is deleted |
| DNS (Route 53) | `pds.foto-log.com` A `35.223.75.163` and `*.foto-log.com` A `35.223.75.163`, TTL 300. `foto-log.com`, `www` and the Resend records have their own records, so the wildcard doesn't affect them |
| Backups bucket | `gs://foto-log-pds-backups` (us-central1): uniform access, public access prevention, versioning, objects and noncurrent versions deleted after 30 days. The VM's service account has only `roles/storage.objectCreator` on it: it can add backups but not read, overwrite or delete them |
| Uptime check | `foto-log-pds-health`: GET `https://pds.foto-log.com/xrpc/_health` every 5 minutes, expects `"version"` |
| Alert policy | "pds.foto-log.com is down" (`infra/monitoring/pds-uptime.json`): 2+ regions failing, to the "foto-log alerts" channel |

Approximate cost: about $20/month (e2-small about $12, disk $3, in-use static IPv4 about $3.65, snapshots and backups under $1 each, plus egress).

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
| `PDS_INVITE_REQUIRED` | `true` |
| `PDS_CONTACT_EMAIL_ADDRESS` | `abuse@foto-log.com` |
| `PDS_EMAIL_FROM_ADDRESS` | `no-reply@foto-log.com` |
| `PDS_EMAIL_SMTP_URL` | `smtps://resend:<key>@smtp.resend.com:465/`, the key from Secret Manager `resend_api_key` |
| `PDS_CRAWLERS` | `https://bsky.network` (empty during Phase 1; set and crawl requested 2026-11-30) |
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

Terms of service and privacy policy URLs aren't set yet. Caddy's ACME email is `abuse@foto-log.com`.

After editing: `sudo systemctl restart pds`.

### Secrets

Copied from `pds.env` into Secret Manager without passing through a terminal or file. No service account has access to them.

| Secret | What |
|---|---|
| `pds-jwt-secret` | `PDS_JWT_SECRET` |
| `pds-admin-password` | `PDS_ADMIN_PASSWORD` (HTTP basic auth as `admin` for admin XRPC calls) |
| `pds-plc-rotation-key` | `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`, the rotation key for every account's DID. Losing it with the VM means accounts can't be moved; keep it |
| `pds-test-account-password` | password of the test account below |
| `resend_api_key` | Resend API key, used in `PDS_EMAIL_SMTP_URL` |
| `pds-backup-passphrase` | GPG passphrase for the nightly backups (also at `/root/.pds-backup-passphrase` on the VM) |

`pds.env` on the VM is the copy the PDS reads; if you rotate one there, add a new version here too.

## Accounts and invites

Invite codes, from the Mac (the admin password stays out of the terminal):

```sh
curl -s -u "admin:$(gcloud secrets versions access latest --secret=pds-admin-password --project=foto-log-app)" \
  -H 'content-type: application/json' -X POST \
  https://pds.foto-log.com/xrpc/com.atproto.server.createInviteCode -d '{"useCount":1}'
```

or on the VM: `sudo pdsadmin create-invite-code`. `sudo pdsadmin help` lists the rest (account list, takedowns, password resets).

Test account: `pdstest.foto-log.com`, `did:plc:uhhurxxaphl5ryfiqkihjuza`, email `abuse@foto-log.com`, password in `pds-test-account-password`.

People sign up in the Bluesky app (Create account → hosting provider → custom → `pds.foto-log.com`) with an invite code. foto-log.com itself has no sign-up button yet.

The PDS doesn't email new accounts on its own. The confirmation email goes out when the app asks for it (in Bluesky: Settings → Account → Verify email).

### New handles show as "invalid handle" at first

Each `name.foto-log.com` gets its certificate from Caddy on demand, on the first HTTPS request. Bluesky's AppView checks the handle the moment the account is created, which is before that certificate exists, so it caches the handle as invalid. To make it check again, re-save the same handle (this sends a fresh identity event through the relay):

```sh
curl -s -u "admin:$(gcloud secrets versions access latest --secret=pds-admin-password --project=foto-log-app)" \
  -H 'content-type: application/json' -X POST \
  https://pds.foto-log.com/xrpc/com.atproto.admin.updateAccountHandle \
  -d '{"did":"did:plc:…","handle":"name.foto-log.com"}'
```

A wildcard certificate issued ahead of time (below) removes the need for this.

## Checks (2026-11-30)

- `/xrpc/_health`: `{"version":"0.4.5069",…}`.
- `describeServer`: `did:web:pds.foto-log.com`, `availableUserDomains: [".foto-log.com"]`, `inviteCodeRequired: true`, contact `abuse@foto-log.com`.
- `/.well-known/oauth-authorization-server`: issuer `https://pds.foto-log.com`, `prompt_values_supported: none, login, consent, select_account, create`.
- PLC: the test account's DID document points at `https://pds.foto-log.com` with handle `at://pdstest.foto-log.com`.
- Email: `requestEmailConfirmation` for the test account returned 200, and the confirmation email arrived at `abuse@foto-log.com` (sent through Resend from `no-reply@foto-log.com`).

## HTTPS for handles

`/pds/caddy/etc/caddy/Caddyfile` serves `*.foto-log.com, *.pds.foto-log.com, pds.foto-log.com` with on-demand TLS. Caddy asks the PDS (`/tls-check`) before getting a certificate, so it gets one only for handles of existing accounts; any other name gets a TLS error. That stays well under Let's Encrypt's limits while sign-ups are by invite. The Phase 1 version is saved next to it as `Caddyfile.phase1`. After editing: `sudo docker restart caddy`.

## Backups

`/usr/local/sbin/pds-backup`, run by `pds-backup.timer` every night at 07:30 UTC (up to 10 minutes later), before the 08:00 snapshot:

1. Copies every SQLite database under `/pds` (`account`, `sequencer`, `did_cache` and each `actors/*/<did>/store.sqlite`) with `sqlite3 .backup`, which is consistent while the PDS runs. Also copies `blocks/` (blobs, once there are any), `pds.env`, `compose.yaml` and the Caddyfile.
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

To restore for real:

1. Download the backup with an owner account: `gcloud storage cp gs://foto-log-pds-backups/daily/… .`.
2. Get the passphrase from `pds-backup-passphrase`.
3. Restore onto the VM, or a new one built as in this doc, and start the PDS.

Caddy will get new certificates.

## Still to do

1. **Wildcard certificate.** Get a certificate for `*.foto-log.com` ahead of time from Caddy through the Route 53 DNS-01 challenge, so new handles verify straight away. This needs a Caddy build with the route53 module and AWS credentials limited to the zone. Do it before sign-ups open beyond invites.
2. **Sign-up from foto-log.com.** Add a "Create a Foto-log account" option to foto-log.com's sign-in. It would use OAuth `prompt=create`, which the PDS supports.
3. **Terms and privacy.** Write the pages and set `PDS_TERMS_OF_SERVICE_URL` and `PDS_PRIVACY_POLICY_URL`.
4. **IPv6.** The default subnet isn't dual-stack.
