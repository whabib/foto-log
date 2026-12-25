# Infrastructure

Everything is in GCP project `foto-log-app` (billing: Pointless Enterprises), region `us-central1`.

## App

| Resource | Name |
|---|---|
| Cloud Run service | `foto-log-web` (min 0 / max 3 instances, 512 MiB, ingress: load balancer only) |
| Runtime service account | `foto-log-web@foto-log-app.iam.gserviceaccount.com`: `roles/cloudsql.client` on the project, plus `roles/secretmanager.secretAccessor` on the secrets below only |
| Artifact Registry (Docker) | `us-central1-docker.pkg.dev/foto-log-app/foto-log`, image `web`. Deploy, preview and scan images (`scan-*` tags) all go here. Cleanup policies (set by hand, see below) delete versions older than a day except the 25 most recent, so a rollback target is always still there. |

### Response headers

`next.config.ts` adds these to every response: `X-Robots-Tag` (no search engines or AI crawlers), `Strict-Transport-Security` (a year, this host only, not subdomains or the preload list), `X-Frame-Options: DENY` with `Content-Security-Policy: frame-ancestors 'none'` (no other site can frame foto-log), `X-Content-Type-Options: nosniff` and `Referrer-Policy`. The policy doesn't limit scripts or images. With HSTS, a broken certificate can't be clicked past, so keep `foto-log-cert` valid.

### Artifact Registry cleanup

The policies are in `infra/artifact-registry/cleanup-policy.json`: a Delete rule for any version (tagged or not) older than 1 day, and a Keep rule for the 25 most recent versions. Keep wins over Delete. A Keep rule by itself deletes nothing, so both are needed. Until Nov 2026 only the Keep rule was set, and the repo grew to about 390 versions. Cleanup runs about once a day. To apply or change them:

```sh
gcloud artifacts repositories set-cleanup-policies foto-log --project=foto-log-app --location=us-central1 \
  --policy=infra/artifact-registry/cleanup-policy.json --no-dry-run
```

Check with `gcloud artifacts repositories describe foto-log --project=foto-log-app --location=us-central1 --format='yaml(cleanupPolicies,cleanupPolicyDryRun)'` and count versions with `gcloud artifacts docker images list us-central1-docker.pkg.dev/foto-log-app/foto-log --format='value(version)' | wc -l`.

### Cloud Run settings

Set once by hand. The deploy workflow only changes the image, so these persist across deploys.

| Setting | Value |
|---|---|
| Env `PUBLIC_URL` | `https://foto-log.com` (turns on production mode) |
| Env `INSTANCE_CONNECTION_NAME` | `foto-log-app:us-central1:foto-log-db` |
| Env `DB_USER` / `DB_NAME` | `fotolog` / `fotolog` |
| Secret env vars | `OAUTH_PRIVATE_KEY`, `COOKIE_SECRET`, `STORE_ENCRYPTION_KEY`, `DB_PASSWORD` (see below) |
| Network | Direct VPC egress on network `default`, subnet `default`, `private-ranges-only` |

## Database (Cloud SQL)

| | |
|---|---|
| Instance | `foto-log-db`, PostgreSQL 17, Enterprise edition, `db-f1-micro` (shared core, 0.6 GB), zonal, us-central1 |
| Connection name | `foto-log-app:us-central1:foto-log-db` |
| Network | **Private IP only** on VPC `default`, via private services access (range `google-managed-services-default`, /20). No public IP. |
| Storage | 10 GB SSD, auto-increase on |
| Backups | Daily at 08:00 UTC, 7 kept |
| Deletion protection | On |
| Database / user | `fotolog` / `fotolog` (built-in user; password in Secret Manager `db-password`) |
| Cost | About $9–11/month (instance about $7.70, storage $1.70, backups under $1) |

The app connects with the Cloud SQL Node.js connector (`@google-cloud/cloud-sql-connector`, private IP, TLS) using the password user. Migrations in `drizzle/` run at server start under an advisory lock (`lib/db/migrate.ts`).

To get a SQL shell, use Cloud SQL Studio in the console. The instance has no public IP, so `gcloud sql connect` from a laptop won't work.

## Secrets (Secret Manager)

| Secret | Env var | Contents |
|---|---|---|
| `oauth-private-key` | `OAUTH_PRIVATE_KEY` | ES256 private JWK, kid `foto-log-2026-10` (OAuth client authentication) |
| `cookie-secret` | `COOKIE_SECRET` | 32 random bytes, base64 (signs the session cookie) |
| `store-encryption-key` | `STORE_ENCRYPTION_KEY` | 32 random bytes, base64 (encrypts OAuth state and sessions in Postgres) |
| `db-password` | `DB_PASSWORD` | Password for database user `fotolog` |
| `index-tick-secret` | `INDEX_TICK_SECRET` | 32 random bytes, hex (Cloud Scheduler's bearer token for `/api/index-tick`) |
| `pds-invite-key` | `PDS_INVITE_KEY` | 32 random bytes, hex (signs requests to the PDS's invite service; see [pds.md](pds.md#the-invite-service)) |
| `resend_api_key` | `RESEND_API_KEY` | Resend API key for notification emails ([Notifications](#notifications)); the same secret the PDS uses for its SMTP ([pds.md](pds.md)) |
| `resend-webhook-secret` | `RESEND_WEBHOOK_SECRET` | Resend webhook signing secret (`whsec_…`) |
| `twilio-account-sid` | `TWILIO_ACCOUNT_SID` | Twilio account SID (`AC…`) |
| `twilio-auth-token` | `TWILIO_AUTH_TOKEN` | Twilio auth token (sends texts, checks inbound webhook signatures) |
| `twilio-messaging-service-sid` | `TWILIO_MESSAGING_SERVICE_SID` | Twilio Messaging Service SID (`MG…`) that holds the A2P 10DLC number |
| `notify-unsubscribe-key` | `NOTIFY_UNSUBSCRIBE_KEY` | 32 random bytes, base64 (signs one-click unsubscribe links) |

All were generated directly into Secret Manager and never written to disk. Only the runtime service account can read them. Mounted as `:latest`, so a new version takes effect on the next deploy. See [auth.md](auth.md) for rotation.

## Photo index (Cloud Scheduler)

The home page lists photos from the `photo_index` table. foto-log writes its own posts and deletes to it directly. Everything else arrives from Bluesky's Jetstream: every 3 minutes, Cloud Scheduler job `foto-log-index-tick` POSTs to `https://foto-log.com/api/index-tick` with `Authorization: Bearer <INDEX_TICK_SECRET>`. Each run reads Jetstream from the cursor saved in `app_state` until it catches up (at most 45 seconds). The stream also carries Bluesky posts, so members' post deletes are recorded in `deleted_post`; each run then deletes the photos that shared those posts, using the member's stored sign-in (without it, the photo is only kept out of the index). Then each run copies the photos of up to 5 members who haven't been backfilled yet; when none are waiting, it backfills one member whose last backfill is over 7 days old again, as a safety net for anything Jetstream missed.

Friends/Favorites lists are indexed the same way, in `friend_index` (one row per `com.foto-log.friend` record: whose list, who is on it), so foto-log can answer "who has this member on their list?" for the `/@name/friend-of` page. foto-log writes its own adds and removes to it directly, Jetstream brings the rest (only members' lists), and a member's backfill reads their whole list and drops rows no longer on it. Each run also backfills the lists of up to 10 members whose `member.friends_indexed_at` is still null, which covers everyone who joined before the index existed. Deleting a foto-log deletes that member's own rows; rows putting them on other members' lists stay, since those lists still hold them.

Each run also deletes expired rows from `view_token`. And it deletes foto-log.com accounts whose email is still unconfirmed a week after sign-up, through the PDS invite service (see [pds.md](pds.md#email-confirmation)). Overlapping runs skip. An always-on worker is #45.

Each run reads from `jetstream2.us-east.bsky.network` first. If that instance can't be reached, or stops (goes quiet for 10 seconds or disconnects) before getting past the saved cursor, it tries `jetstream1.us-east`, then the two `us-west` instances, starting 10 seconds before the cursor. Every read starts 10 seconds early, since the saved cursor may come from another instance and instances' clocks differ slightly; replaying is harmless. `JETSTREAM_URL` overrides the list (one URL, or several separated by commas).

Each run logs one `Index tick` entry with the event and change counts, the instance read (`catchUp.host`), why it stopped (`catchUp.stoppedBy`), and how far the cursor is behind real time (`catchUp.lagSeconds`). If the cursor is more than 15 minutes behind, the run logs an ERROR (`Index tick: the index is behind Jetstream`) and returns 500, so Cloud Scheduler records the attempt as failed. A Jetstream disconnect mid-run is logged as a WARNING and retried from the cursor on the next run.

Cost: Cloud Scheduler's first 3 jobs per billing account are free, and the Cloud Run time is a few seconds every 3 minutes.

Set up once, after the PR that adds the endpoint is merged and deployed (so the service update below builds on the `main` revision):

```sh
# The shared secret.
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create index-tick-secret --project=foto-log-app --data-file=-
gcloud secrets add-iam-policy-binding index-tick-secret --project=foto-log-app \
  --member=serviceAccount:foto-log-web@foto-log-app.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
gcloud run services update foto-log-web --project=foto-log-app --region=us-central1 \
  --update-secrets=INDEX_TICK_SECRET=index-tick-secret:latest

# The job.
gcloud services enable cloudscheduler.googleapis.com --project=foto-log-app
gcloud scheduler jobs create http foto-log-index-tick --project=foto-log-app --location=us-central1 \
  --schedule="*/3 * * * *" --uri=https://foto-log.com/api/index-tick --http-method=POST \
  --attempt-deadline=300s \
  --headers="Authorization=Bearer $(gcloud secrets versions access latest --secret=index-tick-secret --project=foto-log-app)"
```

The attempt deadline is 300 seconds, the same as Cloud Run's default request timeout. A run usually takes well under a minute, but one that also backfills several large repos can take longer, and a shorter deadline would record that as a failed attempt even though the run finished. To change it on the existing job:

```sh
gcloud scheduler jobs update http foto-log-index-tick --project=foto-log-app --location=us-central1 \
  --attempt-deadline=300s
```

Check it with `gcloud scheduler jobs run foto-log-index-tick --project=foto-log-app --location=us-central1` and the `Index tick` lines in the Cloud Run logs. The token is stored in the job's config, so anyone who can view Cloud Scheduler jobs in the project can read it; it only lets them run the indexer.

## Notifications

Members can get an email or a text when a friend uploads a photo, a group they're in gets a photo, someone comments on their photo, or someone replies to one of their comments (issue #136; settings at `/settings/notifications`). All the code is in `lib/notify/`, which imports nothing from `app/`, so the consumer can move to its own service later.

```
 postPhoto, Jetstream photo creates, signGuestbook
        │ publishEvent (best effort)
        ▼
 Pub/Sub topic foto-log-notify-events ──► push subscription foto-log-notify-push (OIDC)
        │                                        │
        │ 5 failed deliveries                    ▼
        ▼                               POST https://foto-log.com/api/notify/events
 topic foto-log-notify-dead              fan out → prefs → verified channels → dedupe → daily cap
                                                 ├─► Resend (email)
                                                 └─► Twilio Messaging Service (texts)
 Twilio inbound (STOP/START) ─► POST /api/notify/twilio  (X-Twilio-Signature)
 Resend webhook (bounce/complaint) ─► POST /api/notify/resend  (svix signature)
```

- Events: `friend_photo` (a member's new photo, to everyone with them on their Friends/Favorites list), `group_photo` (a group's new photo, to its members), `photo_comment` (a top-level guestbook entry signed on foto-log.com, to the photo's owner) and `comment_reply` (a reply signed on foto-log.com, to the author of the entry it answers). Comments and replies made in other apps don't notify. Nobody is told about their own action.
- Tables: `notification_channel` (one email and one US number per member, encrypted, with an HMAC `address_hash` for webhook lookups), `notification_pref` (a row means on), `notification_sent` (one row per event × recipient × channel; dedupes redeliveries and counts the 10-a-day cap; rows over 30 days old are deleted by the index tick), `notification_code_send` (when confirmation codes went out, by member and by address hash, for the 1-a-minute and 5-an-hour limits; kept a day).
- The push endpoint answers 503 when a provider has a retryable error (429, 5xx, timeout), so Pub/Sub redelivers with backoff; after 5 deliveries the message goes to `foto-log-notify-dead`. Malformed events are acked and logged.
- Without `NOTIFY_TOPIC` (local dev) events are handled in-process. Without provider keys, messages are logged (`Notification email not sent` / `Notification text not sent`) instead of sent; in production those are WARNINGs.

### Cloud Run settings for notifications

| Env | Value |
|---|---|
| `NOTIFY_TOPIC` | `foto-log-notify-events` |
| `NOTIFY_PUSH_AUDIENCE` | `https://foto-log.com/api/notify/events` |
| `NOTIFY_PUSH_SERVICE_ACCOUNT` | `foto-log-notify-push@foto-log-app.iam.gserviceaccount.com` |
| `NOTIFY_EMAIL_FROM` (optional) | defaults to `Foto-log <no-reply@foto-log.com>` |
| Secrets | `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID`, `NOTIFY_UNSUBSCRIBE_KEY` |

### Setup (run once, after the PR is merged and deployed)

The migration runs on deploy. Until the commands below are run, publishing fails quietly (a WARNING per event) and nothing is sent; the settings page still works, and confirmation codes are only logged until the provider secrets exist.

```sh
P=foto-log-app
WEB_SA=foto-log-web@$P.iam.gserviceaccount.com
PUSH_SA=foto-log-notify-push@$P.iam.gserviceaccount.com
PROJECT_NUMBER=$(gcloud projects describe $P --format='value(projectNumber)')
PUBSUB_SA=service-$PROJECT_NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com

# Topics, and the web service may publish to the events topic only.
gcloud services enable pubsub.googleapis.com --project=$P
gcloud pubsub topics create foto-log-notify-events --project=$P
gcloud pubsub topics create foto-log-notify-dead --project=$P
gcloud pubsub topics add-iam-policy-binding foto-log-notify-events --project=$P \
  --member=serviceAccount:$WEB_SA --role=roles/pubsub.publisher

# The identity Pub/Sub signs push requests as. Pub/Sub's own agent must be able to mint its tokens.
gcloud iam service-accounts create foto-log-notify-push --project=$P --display-name="Pub/Sub push to foto-log notifications"
gcloud iam service-accounts add-iam-policy-binding $PUSH_SA --project=$P \
  --member=serviceAccount:$PUBSUB_SA --role=roles/iam.serviceAccountTokenCreator

# Push subscription through the load balancer (the run.app URL is closed to the internet),
# with a dead-letter topic after 5 tries and backoff between retries.
gcloud pubsub subscriptions create foto-log-notify-push --project=$P --topic=foto-log-notify-events \
  --push-endpoint=https://foto-log.com/api/notify/events \
  --push-auth-service-account=$PUSH_SA --push-auth-token-audience=https://foto-log.com/api/notify/events \
  --ack-deadline=60 --message-retention-duration=1d \
  --min-retry-delay=10s --max-retry-delay=600s \
  --dead-letter-topic=foto-log-notify-dead --max-delivery-attempts=5
# Pub/Sub's agent forwards to the dead-letter topic and acks on the subscription.
gcloud pubsub topics add-iam-policy-binding foto-log-notify-dead --project=$P \
  --member=serviceAccount:$PUBSUB_SA --role=roles/pubsub.publisher
gcloud pubsub subscriptions add-iam-policy-binding foto-log-notify-push --project=$P \
  --member=serviceAccount:$PUBSUB_SA --role=roles/pubsub.subscriber
# Somewhere to look at dead letters (kept 7 days).
gcloud pubsub subscriptions create foto-log-notify-dead-sub --project=$P --topic=foto-log-notify-dead \
  --message-retention-duration=7d

# Secrets. resend_api_key already exists (the PDS's SMTP uses it), so it's only granted below.
# Paste each other provider value when prompted (read -s keeps it off the screen and out of history).
openssl rand -base64 32 | tr -d '\n' | gcloud secrets create notify-unsubscribe-key --project=$P --data-file=-
for s in resend-webhook-secret twilio-account-sid twilio-auth-token twilio-messaging-service-sid; do
  read -rs -p "$s: " v; echo
  printf %s "$v" | gcloud secrets create $s --project=$P --data-file=-
done
for s in notify-unsubscribe-key resend_api_key resend-webhook-secret twilio-account-sid twilio-auth-token twilio-messaging-service-sid; do
  gcloud secrets add-iam-policy-binding $s --project=$P \
    --member=serviceAccount:$WEB_SA --role=roles/secretmanager.secretAccessor
done

gcloud run services update foto-log-web --project=$P --region=us-central1 \
  --update-env-vars=NOTIFY_TOPIC=foto-log-notify-events,NOTIFY_PUSH_AUDIENCE=https://foto-log.com/api/notify/events,NOTIFY_PUSH_SERVICE_ACCOUNT=$PUSH_SA \
  --update-secrets=NOTIFY_UNSUBSCRIBE_KEY=notify-unsubscribe-key:latest,RESEND_API_KEY=resend_api_key:latest,RESEND_WEBHOOK_SECRET=resend-webhook-secret:latest,TWILIO_ACCOUNT_SID=twilio-account-sid:latest,TWILIO_AUTH_TOKEN=twilio-auth-token:latest,TWILIO_MESSAGING_SERVICE_SID=twilio-messaging-service-sid:latest
```

Dead letters: `gcloud pubsub subscriptions pull foto-log-notify-dead-sub --project=foto-log-app --limit=10` (add `--auto-ack` to clear them). A log-based alert like the index-tick one can count `Notification send failed` WARNINGs.

### Resend

1. In Resend, add the domain `foto-log.com` (region us-east-1). Resend shows the exact records; add them in **Route 53** (hosted zone for foto-log.com), typically:

   | Name | Type | Value |
   |---|---|---|
   | `resend._domainkey.foto-log.com` | TXT | the DKIM public key Resend shows (`p=MIGf…`) |
   | `send.foto-log.com` | MX | `10 feedback-smtp.us-east-1.amazonses.com` |
   | `send.foto-log.com` | TXT | `"v=spf1 include:amazonses.com ~all"` |
   | `_dmarc.foto-log.com` | TXT | `"v=DMARC1; p=none; rua=mailto:abuse@foto-log.com"` (skip if one exists) |

   With the AWS CLI, for each record (`ZONE` from `aws route53 list-hosted-zones-by-name --dns-name foto-log.com`):

   ```sh
   aws route53 change-resource-record-sets --hosted-zone-id ZONE --change-batch '{"Changes":[{"Action":"UPSERT","ResourceRecordSet":{
     "Name":"send.foto-log.com","Type":"TXT","TTL":300,"ResourceRecords":[{"Value":"\"v=spf1 include:amazonses.com ~all\""}]}}]}'
   ```

   Then press Verify in Resend.
2. Notifications use the existing API key in Secret Manager `resend_api_key`, the one the PDS sends its email with. It needs sending access for `foto-log.com`.
3. Add a webhook to `https://foto-log.com/api/notify/resend` for `email.bounced` and `email.complained`; its signing secret is `resend-webhook-secret`.

### Twilio

1. The Messaging Service (with the A2P 10DLC campaign's number) gives `twilio-messaging-service-sid`; the account's SID and auth token are the other two secrets.
2. In the Messaging Service's **Integration**, set "Send a webhook" with request URL `https://foto-log.com/api/notify/twilio` (HTTP POST). The URL must be exactly this: Twilio signs it, and the route checks the signature against it.
3. In **Opt-Out Management**, keep Advanced Opt-Out on (STOP, START and HELP replies). The HELP reply can say: "Foto-log notifications. Help: abuse@foto-log.com. Msg & data rates may apply. Reply STOP to opt out."
4. For the campaign's screenshots: the consent wording is on `/settings/notifications` under the mobile number field, with links to `/privacy` (SMS section) and `/terms#sms-terms`.

## CI/CD

- `.github/workflows/ci.yml`: on every PR, runs lint, typecheck and build.
- `.github/workflows/deploy.yml`: on push to `main`, builds the image, tags it with the commit SHA, pushes it, deploys it to Cloud Run tagged `main`, and routes 100% of traffic to the new revision (`update-traffic --to-latest`). The deploy sets a startup probe on `/health` (every 2 seconds, up to 60 seconds), so a revision that can't reach the database never gets ready and never gets traffic. The probe is part of the service's config, so preview deploys and every cold start use it too. After traffic moves, the workflow checks `https://foto-log.com/health` for up to 90 seconds, until the new revision answers `ok` (`/health` reports the revision serving it, from `K_REVISION`); if it never does, it sends traffic back to the revision that was tagged `main` before the deploy, moves the `main` tag back to it, and fails.
- `.github/workflows/preview.yml` (run by hand from the Actions tab, or `gh workflow run preview.yml -f pr=NN -f action=deploy`) tries a PR on the real domain before merging. `deploy` builds the PR's head and deploys it with `--no-traffic --tag=prNN`; `promote` sends 100% of traffic to that tag; `restore` sends traffic back to the revision tagged `main`, which `deploy.yml` moves to each revision it deploys from `main` (a preview deploy becomes Cloud Run's latest revision, so restoring to "latest" would serve the preview). `restore` doesn't look up the PR, so it works after the PR is closed. Only PRs from branches in this repository are deployed. The next merge to `main` also moves traffic back to the latest revision.
- GitHub Actions authenticates with Workload Identity Federation, not JSON keys:
  - Pool `github`, provider `github`, restricted to repository ID `1406276002` (whabib/foto-log) and owner ID `779276`.
  - It impersonates `github-deployer@foto-log-app.iam.gserviceaccount.com`, which has `roles/run.developer` on the project, `roles/artifactregistry.writer` on the `foto-log` repo, and `roles/iam.serviceAccountUser` on the runtime service account only.
- `run.developer` can't change who's allowed to call the service, so the CI pipeline can't make the service private or public. That stays a manual decision.

## Edge (global external HTTPS load balancer)

| Resource | Name / value |
|---|---|
| Static IPv4 | `foto-log-ip`: `136.81.16.163` |
| Static IPv6 | `foto-log-ipv6`: `2600:1901:0:461c::` |
| Serverless NEG | `foto-log-web-neg` (us-central1 → Cloud Run `foto-log-web`) |
| Backend service | `foto-log-web-be` (EXTERNAL_MANAGED, Cloud CDN on: `USE_ORIGIN_HEADERS`, cache key includes Next's router headers; see [Cloud CDN](#cloud-cdn)) |
| URL map (HTTPS) | `foto-log-https`: everything goes to the backend; `www.foto-log.com` gets a 301 to `foto-log.com` |
| URL map (HTTP) | `foto-log-http-redirect`: 301 to HTTPS |
| Certificate | `foto-log-cert`: Google-managed, for `foto-log.com` and `www.foto-log.com` |
| Proxies | `foto-log-https-proxy`, `foto-log-http-proxy` |
| Forwarding rules | `foto-log-https-v4`, `foto-log-http-v4`, `foto-log-https-v6`, `foto-log-http-v6` |

### DNS

DNS for foto-log.com is hosted in **AWS Route 53** (the registrar is Amazon), so these records are managed there, not in GCP:

| Name | Type | Value |
|---|---|---|
| `foto-log.com` | A | `136.81.16.163` |
| `foto-log.com` | AAAA | `2600:1901:0:461c::` |
| `www.foto-log.com` | A | `136.81.16.163` |
| `www.foto-log.com` | AAAA | `2600:1901:0:461c::` |

The managed certificate only becomes ACTIVE after these records resolve to the load balancer. That can take anywhere from 15 minutes to about a day. Check with:

```sh
gcloud compute ssl-certificates describe foto-log-cert --global --project=foto-log-app --format='value(managed.status, managed.domainStatus)'
```

### Ingress

Cloud Run ingress is `internal-and-cloud-load-balancing`, so public internet traffic must come through the load balancer; qualifying internal traffic can still reach the service directly. Direct public requests to the `*.run.app` URL return 404. The deploy workflow doesn't change this setting.

### Image proxy

Pages load photos, thumbnails and member page images (title image, wallpaper, profile photos) from one of two copies, and switch to the other, once per image, if the first fails to load (so a failing fallback can't loop):

- **Bluesky's CDN first** (the default): `cdn.bsky.app`, which serves blobs from any PDS, with foto-log's own copy as the fallback. Bluesky's CDN costs foto-log nothing.
- **foto-log's own copy first** (`IMAGE_SOURCE=foto-log` on the Cloud Run service): `/api/blob/<did>/<cid>` (full size) and `/api/blob/<did>/<cid>/thumb` (thumbnails), with Bluesky's CDN as the fallback, so pages don't depend on Bluesky's services (#87). This moves image traffic onto our Cloud CDN bill: about $0.08/GB to visitors in North America, $0.0075 per 10,000 requests, and $0.01/GB to fill the cache from Cloud Run (prices checked 2026-12-23). A page with a photo and ten thumbnails is roughly 1 MB.

To switch, set or remove the variable: `gcloud run services update foto-log-web --region=us-central1 --project=foto-log-app --update-env-vars=IMAGE_SOURCE=foto-log` (or `--remove-env-vars=IMAGE_SOURCE`). Image URLs are built when a page is rendered, so pages change right away; images already cached by browsers under the other URL aren't affected.

The routes (`app/api/blob/[did]/[cid]/route.ts` and `…/thumb/route.ts`, both `lib/blob-proxy-route.ts`):

- serve only foto-log members (in `member`, `photo_index` or `member_settings`) who aren't banned and haven't deleted their foto-log, so it isn't an open proxy for any ATProto blob (otherwise 404; the page then falls back to Bluesky's CDN, which is how avatars of non-members in Friends lists still show). The check is one query per DID, shared by concurrent requests and reused for a minute (`lib/blob-proxy-server.ts`); a ban or deleted foto-log drops it at once on that instance. Link previews (OpenGraph) for accounts it won't serve use Bluesky's CDN, since crawlers can't fall back;
- resolve the DID to its PDS and call `com.atproto.sync.getBlob` through the SSRF-protected fetch (no private addresses, 5 MB cap, 15 s timeout). It follows up to two https redirects, each checked the same way, because Bluesky's PDSes answer getBlob with a redirect to their object storage. Before 2026-12-22 redirects were refused, so the proxy failed for every Bluesky-hosted member;
- check the bytes hash to the CID in the URL (502 if not) and sniff the type from the bytes: only JPEG, PNG, WebP, GIF and AVIF are served, never SVG (415);
- full size: serve the blob as stored (foto-log strips EXIF and location before uploading). Thumbnails: scaled with sharp to fit 640×640 (never enlarged), turned upright, metadata dropped, as a JPEG (`lib/blob-thumb.ts`); an image sharp can't decode, or over 25 million pixels, is a 415. Thumbnail requests are handled two at a time per instance, from download to resize, with up to 24 more waiting (holding nothing); past that the route answers 503 (not cached) before downloading, and the page falls back to Bluesky's CDN, so a burst can't run the 512 MiB instance out of memory;
- answer `Cache-Control: public, max-age=31536000, s-maxage=86400, immutable` (a CID names exactly one file; the CDN keeps it for a day, so a removed image can't stay there longer if invalidating it fails), with `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Content-Disposition: inline`. 400/404/415/502 get `public, max-age=60` so retries are absorbed; 500s aren't cached.

Cloud CDN (below) caches every image at the edge, so each one reaches Cloud Run (and the member's PDS) about once per edge location; the thumbnail is made once per cache fill.

Failures are logged as WARNING `Image proxy refused a blob` with `did`, `cid` and `reason` (`not_member`, `pds_not_found`, `unresolved`, `pds_error`, `fetch_failed`, `too_large`, `cid_mismatch`, `not_image`, `undecodable`), and `thumb`.

#### Cloud CDN

Turned on 2026-11-30 (approved by Warren), with the command below.

Cloud CDN caches proxied images at the edge, so image requests don't all reach Cloud Run. It runs on the backend service with cache mode `USE_ORIGIN_HEADERS`, which caches only responses that say they're public (the image proxy, Next's `/_next/static` files) and leaves pages alone: dynamic pages send `private, no-cache, no-store`.

The cache key must include Next's router headers. Next adds `Vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch` to every App Router response, the image proxy included, and the route can't remove it. Cloud CDN won't cache a response whose `Vary` names a header outside its short allowed list (`Accept`, `Accept-Encoding`, `Origin` and a few others) unless that header is part of the cache key. With those four headers in the cache key, the proxy's images are cacheable, and if a public page is ever cached, its HTML and its RSC payload (which Next serves at the same URL) get separate entries. Image requests don't send those headers, so all of them share one entry per URL.

```sh
gcloud compute backend-services update foto-log-web-be \
  --global --project=foto-log-app \
  --enable-cdn --cache-mode=USE_ORIGIN_HEADERS \
  --cache-key-include-http-header=rsc,next-router-state-tree,next-router-prefetch,next-router-segment-prefetch
```

If Next changes the headers it varies on, compare `curl -sI` of a proxied image with the list above and update the cache key.

The default CDN settings that came with it: negative caching on, request coalescing on, serve-while-stale 1 day. Changes take a few minutes to reach every edge location.

What's cached: proxied images (`/api/blob/…`, a day), `/_next/static` files, and `/oauth/jwks.json` and `/oauth/client-metadata.json` (they send `public, max-age=300`, so a cached copy is fresh for 5 minutes). Five minutes isn't an upper bound on how long an old copy can be served: with serve-while-stale (1 day) the CDN can keep serving an expired copy while it revalidates, or if the origin is failing. So when rotating the OAuth key, keep the old key published alongside the new one, as [the rotation steps](auth.md#rotating-the-oauth-key) already say. If an old copy has to go right away, invalidate it: `gcloud compute url-maps invalidate-cdn-cache foto-log-https --path=/oauth/jwks.json --global --project=foto-log-app` (and the same for `/oauth/client-metadata.json`). Pages, `/health` and API responses send `private`/`no-store` or no caching headers and aren't cached. To check: `curl -sI` a proxied image a few times and look for an `Age` header; a page (`curl -sI https://foto-log.com/`) should never have one.

To turn it off:

```sh
gcloud compute backend-services update foto-log-web-be --global --project=foto-log-app --no-enable-cdn
```

To drop one cached URL (for example after a mistake on a public route): `gcloud compute url-maps invalidate-cdn-cache foto-log-https --path='/the/path' --global --project=foto-log-app`.

## PDS (pds.foto-log.com)

foto-log's own ATProto PDS runs on a separate VM, `foto-log-pds`, outside Cloud Run and the load balancer. See [pds.md](pds.md) for its resources, firewall, settings, secrets and what's left for Phase 2. Setting it up also deleted the default network's `default-allow-ssh` and `default-allow-rdp` rules: SSH to any VM in the project goes through IAP.

## Logging

The server logs through `lib/log.ts`. In production each entry is one line of JSON, which Cloud Logging reads as a structured entry: `severity` (INFO, WARNING, ERROR) sets the level, `message` is the summary, and every other field can be searched, for example `jsonPayload.did="did:plc:…"`. Errors are written out with their name, message, stack, cause and fields like `status`. An ERROR entry that carries an error also gets the stack in `stack_trace`, so Error Reporting groups it. Locally (`npm run dev`) it logs to the console as before. `LOG_FORMAT=json` or `LOG_FORMAT=pretty` overrides either.

Useful Logs Explorer queries (resource `cloud_run_revision`, service `foto-log-web`):

- Everything that went wrong: `severity>=WARNING`
- Index runs: `jsonPayload.message=~"^Index tick"`
- One member: `jsonPayload.did="did:plc:…"`

## Monitoring and alerts

Set up once, by hand. The alert policies are in `infra/monitoring/`. Run these from the repo root, signed in to gcloud as a project owner.

```sh
gcloud services enable monitoring.googleapis.com billingbudgets.googleapis.com --project=foto-log-app

# Where alerts go: an email channel (the channels command is still in gcloud beta).
gcloud beta monitoring channels create --project=foto-log-app \
  --display-name="foto-log alerts" --type=email --channel-labels=email_address=YOU@example.com
CHANNEL=$(gcloud beta monitoring channels list --project=foto-log-app \
  --filter='displayName="foto-log alerts"' --format='value(name)')

# Uptime check: GETs https://foto-log.com/health every 5 minutes from several regions
# and expects "ok":true (it returns 503 when the database can't be reached).
gcloud monitoring uptime create foto-log-health --project=foto-log-app \
  --resource-type=uptime-url --resource-labels=host=foto-log.com,project_id=foto-log-app \
  --protocol=https --path=/health --period=5 --timeout=10 \
  --matcher-type=contains-string --matcher-content='"ok":true'

# Alert policies: site down (2+ regions failing the uptime check), more than 10
# 5xx responses in 5 minutes, and Cloud SQL CPU, memory or disk running high.
for policy in uptime cloud-run-5xx cloud-sql; do
  gcloud monitoring policies create --project=foto-log-app \
    --policy-from-file="infra/monitoring/$policy.json" --notification-channels="$CHANNEL"
done

# Billing budget for this project, with emails at 50%, 90% and 100%, and at 100% of the forecast.
# Needs Billing Account Administrator (or Costs Manager) on the billing account.
# The amount is a starting point: today's run rate is roughly $30/month
# (Cloud SQL about $10, the load balancer's forwarding rules about $18, Cloud Run a little).
BILLING=$(gcloud billing projects describe foto-log-app --format='value(billingAccountName)' | sed 's|billingAccounts/||')
gcloud billing budgets create --billing-account="$BILLING" \
  --display-name="foto-log-app monthly" --budget-amount=50USD \
  --filter-projects=projects/foto-log-app \
  --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 \
  --threshold-rule=percent=1.0,basis=forecasted-spend \
  --notifications-rule-monitoring-notification-channels="$CHANNEL"
```

Check them with `gcloud monitoring policies list --project=foto-log-app --format='table(displayName,enabled)'` and `gcloud monitoring uptime list-configs --project=foto-log-app`. To test the email channel, go to **Monitoring → Alerting → Edit notification channels** in the console and send a test notification from "foto-log alerts".

Uptime checks, alert policies and email notifications are free at this size. Budgets are free.

Failed index runs have their own alert, created separately because it matches log entries rather than a metric. It emails at most once an hour when an index run logs `Index tick failed` or `Index tick: the index is behind Jetstream`, or when Cloud Scheduler logs a failed attempt for `foto-log-index-tick` (a 500, a 401 from a token that no longer matches, or a run past the 300-second deadline):

```sh
gcloud monitoring policies create --project=foto-log-app \
  --policy-from-file=infra/monitoring/index-tick.json --notification-channels="$CHANNEL"
```

In a new shell, set `CHANNEL` again first with the `gcloud beta monitoring channels list` command above.

## Rate limits

`lib/rate-limit-server.ts` limits three actions, counted in the `rate_limit_hit` table (one row per action, keyed by a keyed hash of the IP address or DID, so no addresses are stored). The index tick deletes rows older than a day. Every Cloud Run instance shares the table, and each check and insert runs under an advisory lock on that bucket and key, so the limits hold across instances and against bursts. The sign-in limit uses the client address the load balancer appends to `X-Forwarded-For` (the entry before the load balancer's own address), not the leftmost entry, which the client can set (`lib/client-ip-server.ts`).

| Action | Per | Limits | When over |
|---|---|---|---|
| Starting a sign-in (`/login`, or continuing after confirming a new account's email) | IP address | 20 in 10 minutes, 100 a day | Back to `/login` with "Too many sign-in attempts" |
| Posting a photo (`POST /api/photos`), failed tries included | Member | 20 an hour, 60 a day | 429 with a message the post page shows |
| Signing a guestbook or replying to an entry | Member | 10 in 10 minutes, 100 a day | The guestbook form shows the error |

Sign-ups have their own per-IP limit (`signup_attempt`, [Signing up](pds.md#signing-up)), and notification codes have theirs ([Notifications](#notifications)).

## Moderation labels

foto-log follows Bluesky's moderation service (`moderation.bsky.app`, `did:plc:ar7c4by46qjdydhdevvrndac`, labels served at `https://mod.bsky.app`). Code: `lib/moderation.ts` (which labels do what) and `lib/moderation-server.ts`.

- **The stream.** Each index run reads `com.atproto.label.subscribeLabels` from the cursor in `app_state` (`label_cursor`) for up to 20 seconds, or until it's quiet for 3, and saves labels on members' accounts and records in `moderation_label`. A run that times out leaves the frames it hasn't saved for the next one. Membership is checked per frame. A negation is kept as a row with `neg` set, and a row only changes for a label with a newer `cts`, so replays and lookups can't undo newer changes. A frame that can't be decoded or saved stops the read, and the cursor stays before it. The first run has no cursor, so it starts from now. The stream covers the whole network, at about one label a second as of December 2026. Labels are trusted over TLS from the endpoint in the labeler's DID document; their signatures aren't checked.
- **Existing labels.** Once there's a cursor, each run spends up to 40 seconds looking up current labels, with `queryLabels`, for members whose photos are indexed but whose `member.labels_checked_at` is null. That covers everyone on the first deploy, each new member after their first backfill, and everyone again if the stream says the cursor is older than what it keeps (`OutdatedCursor`), or that it's ahead of the stream (`FutureCursor`, after the labeler starts its numbering over; the cursor is dropped too, and the next run starts from now). Bluesky has wildcard queries turned off, so each lookup names the account, every indexed photo's record and post, and anything of theirs already labeled (guestbook replies). A lookup that runs out of time resumes at `member.labels_lookup_after`. A saved label that a lookup no longer returns is negated. A failed lookup leaves the member unchecked for the next run and doesn't hold up others. New members are also looked up right after their photos are indexed at sign-in.
- **Accounts not looked up.** Pages of non-members (read from their PDS), and of members whose lookup isn't done, ask `queryLabels` directly, cached for 5 minutes. A new member stays out of the lists until their first lookup finishes (`member.labels_looked_up`, the `unlisted_member` view), and the image proxy asks live too. Members from before this feature start as true, so the site isn't empty after the deploy; their first lookups run within a few index runs. Indexing a photo whose post is older than the member's lookup starts a new one. If Bluesky's labeler is down, those pages fail; pages of members already looked up don't depend on it.
- **Versions.** Labels on different versions are kept apart, so lifting one leaves the others. A label that names a `cid` applies only to that version of the photo record or post. Editing a removed photo to a new version shows it again, unless an admin hid it. Photos indexed before `photo_index.post_cid` existed count as matching.
- **Rolling back past migration 0025.** Migrations aren't undone when a deploy rolls back. Revisions from before 0025 (PR 156) save labels by the old key, so with 0025 applied, the first new label about a member makes each run log `Moderation labels: catch-up failed`. Nothing is lost: the cursor stays before that label, and saved labels stay in force. Fix forward: deploy a revision with 0025, and the next run catches up. If the old revision has to stay for long, put its key back in Cloud SQL Studio. That keeps one label per subject and value, a removal in force first:

  ```sql
  BEGIN;
  DELETE FROM moderation_label a USING moderation_label b
    WHERE (a.src, a.uri, a.val) = (b.src, b.uri, b.val) AND (a.neg, b.cts, b.ctid) > (b.neg, a.cts, a.ctid);
  ALTER TABLE moderation_label DROP CONSTRAINT moderation_label_identity;
  ALTER TABLE moderation_label ADD CONSTRAINT moderation_label_src_uri_val_pk PRIMARY KEY (src, uri, val);
  COMMIT;
  ```

  Before deploying a revision with 0025 again, swap the constraint back with 0025's two `ALTER TABLE` statements, since the migration won't run twice.
- **What labels do.** `!hide`, `!takedown` and `!suspend` remove content. On an account, the main and photo pages show "This fotolog isn't available", other pages 404, and the account drops out of every list and the image proxy (the `hidden_member` view, which also covers bans). On a photo's post or record, the photo page shows a notice instead of the photo, caption and guestbook, and the image proxy refuses its image. `impersonation`, `rumor`, `!no-promote` and `!no-unauthenticated` do nothing. Every other label, including ones Bluesky adds later, covers the photo with a blur and a Show photo button, and a label on the account covers each of its photos. Covered and removed photos stay off the home page, the directories and friend cards (the `flagged_photo` view), and labeled photos get no link preview. `moderation_removed_image` keeps the images of removed photos, so the proxy still refuses them if the photo leaves the index. Guestbook entries combine the labels the AppView returns with them, the labels saved here, and overrides; removed entries don't count toward the 100-entry limit. If labels can't be read, the page fails rather than showing what may be removed.
- **Overrides.** `/admin/moderation` lists every labeled or overridden subject, 100 a page, with a search by handle, DID or URI. Show anyway ignores a subject's labels, Hide removes it without a label (the form above the list takes the link to a fotolog, photo or Bluesky post that isn't listed, or an @name, DID or at:// address), and Follow labels clears the override (`moderation_override`).
- **Cached images.** Proxied images are cached by Cloud CDN for a day. The proxy checks for a removal before and after fetching an image, and gives up on an invalidation after 5 seconds. When an account or photo is removed (a label or an admin's Hide), the app invalidates its `/api/blob/…` paths. That needs `CDN_URL_MAP=foto-log-https` on the Cloud Run service, and permission for the runtime service account to invalidate the URL map. Without either, it logs `CDN cache not invalidated` or a WARNING and goes on. Images served from Bluesky's own CDN (the default source) follow Bluesky's takedowns there. One-time setup:

  ```sh
  P=foto-log-app
  gcloud iam roles create cdnInvalidator --project=$P --title="CDN invalidator" \
    --permissions=compute.urlMaps.invalidateCache,compute.urlMaps.get
  gcloud projects add-iam-policy-binding $P \
    --member=serviceAccount:foto-log-web@$P.iam.gserviceaccount.com --role=projects/$P/roles/cdnInvalidator
  gcloud run services update foto-log-web --region=us-central1 --project=$P --update-env-vars=CDN_URL_MAP=foto-log-https
  ```

- **Alerting.** A failed read or save logs `Moderation labels: catch-up failed`, and labels more than 15 minutes old log `Moderation labels: the stream is behind`. A member whose lookup failed logs `Moderation labels: a member's lookup failed`. All are ERRORs, and none fails the photo index. The alert policy is in `infra/monitoring/moderation-labels.json`:

  ```sh
  gcloud monitoring policies create --project=foto-log-app \
    --policy-from-file=infra/monitoring/moderation-labels.json --notification-channels="$CHANNEL"
  ```

## Photo views

Photo views are counted in the `photo_view` table: one row per photo per hour (`view_hour`, the start of the UTC hour), with an `impressions` count. Nothing about the viewer is stored. A photo page or member page renders a signed, single-use token for its center photo (not for the photo's owner). Once the page has been visible for about 2.5 seconds, the browser POSTs the token to `/api/views`, once per photo per browser tab (kept in `sessionStorage`). The server counts it only if the signature is valid, it arrives between 2 seconds and 10 minutes after the page was rendered, it hasn't been used before (used tokens are kept in the `view_token` table, shared by every instance, until they expire), and the photo is in `photo_index`. A photo's counts are deleted with its `photo_index` row (a cascading foreign key), so a photo deleted and posted again under the same key starts from zero. Admins see the counts at `/admin/reports`.

If a shared key-value store is ever needed (for rate limiting, caching, or if `view_token` outgrows Postgres), Memorystore fits the existing network: Cloud Run already has Direct VPC egress on `default`. As of November 2026 in us-central1, the smallest Memorystore for Valkey (one `shared-core-nano` node, 1.4 GB) is about $23 a month and needs a one-time Private Service Connect service connection policy on `default`; Memorystore for Redis Basic (1 GB) is about $36 a month and uses the private services access range Cloud SQL already uses.
