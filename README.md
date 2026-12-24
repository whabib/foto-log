# foto-log

A revival of [Fotolog.com](https://en.wikipedia.org/wiki/Fotolog), the late-2000s site where everyone kept a fotolog, rebuilt on the [AT Protocol](https://atproto.com) so it has a better chance of surviving than the original did.

Hosted at **[foto-log.com](https://foto-log.com)**.

## The idea

Fotolog was simple: one photo a day, a caption, and a guestbook where friends left comments. Its posts lived on a single company's servers, and when that company stopped, they were gone.

foto-log keeps the same one-photo-a-day rhythm, but posts are stored as records in each user's own AT Protocol repository (their PDS), under a custom lexicon. Users sign in with their existing Atmosphere / Bluesky identity (or get a `name.foto-log.com` account on foto-log's own PDS), own their data, and can take it with them. If foto-log.com ever goes away, the photos don't.

## Stack (v1)

- **Language / framework:** TypeScript, Next.js
- **AT Protocol:** `@atproto/api`, `@atproto/oauth-client-node` (OAuth sign-in with the user's PDS)
- **Lexicons:** `com.foto-log.photo`, `com.foto-log.profile` and `com.foto-log.friend` (custom record types), plus the `com.foto-log.authFull` permission set
- **Database:** Postgres via Drizzle ORM (indexing / app view state)
- **Hosting:** Google Cloud Run, Cloud SQL, Secret Manager, Artifact Registry, Cloud Scheduler, and a Compute Engine VM running foto-log's own PDS (pds.foto-log.com)

## Development

Needs Node 24 and Docker.

```sh
npm install
npm run db:up      # local Postgres on 127.0.0.1:54329
npm run dev        # http://127.0.0.1:3000 (use 127.0.0.1, not localhost, so sign-in cookies work)
npm test
npm run lint
npm run typecheck
npm run build
```

Local dev needs no secrets. Sign-in uses an ATProto loopback OAuth client, so you can sign in with a real Bluesky (or other ATProto) account against your local server, including an account on pds.foto-log.com. Without `PUBLIC_URL`, the app runs in dev mode and uses built-in dev values for `COOKIE_SECRET`, `STORE_ENCRYPTION_KEY`, `INDEX_TICK_SECRET` and the other secrets that production reads from Secret Manager.

Migrations in `drizzle/` run automatically when the server starts. After changing `lib/db/schema.ts`, run `npm run db:generate` to add a migration.

The home page lists photos from the index. It only holds photos by members of your local database, which starts empty: production's members aren't copied. Signing in locally makes you a member and copies your own photos in, so sign in with an account that has foto-log photos, or post one locally. In production, Cloud Scheduler also runs an index tick every 3 minutes to pick up members' new posts from Jetstream and backfill their photos. Nothing calls it locally, so to do that (and expire week-old unconfirmed sign-ups), run a tick by hand:

```sh
curl -X POST -H "Authorization: Bearer dev-index-tick" http://127.0.0.1:3000/api/index-tick
```

Creating accounts at `/signup` doesn't work locally: it needs `PDS_INVITE_KEY` and the PDS's invite service, which is only reachable inside Google Cloud's VPC, so the page and the admin page say sign-up isn't available. See [docs/pds.md](docs/pds.md) for how sign-up, email confirmation and the invite service work.

The FAQ page (`/faq`) is rendered from [`content/faq.md`](content/faq.md) when the site is built: edit that file and merge to update it.

### Lexicons

The record types live in `lexicons/com/foto-log/` (`photo`, `profile`, `friend`, and the `authFull` permission set). After changing one, regenerate the client code; CI fails if `lib/lexicon/` is out of date:

```sh
npm run lex:gen
```

Once a change is merged, publish the lexicons to the foto-log.com account's repo so other apps can resolve them:

```sh
npm run lex:publish -- --dry-run   # list what would be published
LEXICON_ACCOUNT=foto-log.com LEXICON_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx npm run lex:publish
```

`LEXICON_APP_PASSWORD` is an app password for that account. Set `LEXICON_SERVICE` to the account's PDS if it isn't on bsky.social (the default). See [docs/lexicon.md](docs/lexicon.md).

### Optional environment variables

None of these are needed for local dev.

| Variable | What it does |
| --- | --- |
| `APPVIEW_URL` | AppView for guestbooks, reply permissions and follow relationships, instead of Bluesky's public one (`https://public.api.bsky.app`). https only in production |
| `IMAGE_SOURCE` | `foto-log` to load images from foto-log's own copy first (Bluesky's CDN as fallback); unset, Bluesky's CDN first |
| `DATABASE_URL` | Postgres to use instead of the Docker one (`postgres://fotolog:fotolog@127.0.0.1:54329/fotolog`) |
| `PORT` | Port for the dev server and loopback OAuth redirect (default `3000`) |
| `JETSTREAM_URL` | Jetstream instance(s) for the index tick, comma-separated, instead of the defaults (Bluesky's four, then two community backups from microcosm) |
| `LOG_FORMAT` | `json` or `pretty`, to force a log format (dev defaults to pretty, production to JSON) |
| `PDS_INVITE_KEY`, `PDS_INVITE_URL` | Key and URL for the PDS invite service, which `/signup` needs (production only) |
| `PUBLIC_URL` | Production's base URL. Setting it switches off dev mode, so every secret must then be set |

### Deploying

Merges to `main` deploy to Cloud Run automatically. Building the Docker image yourself needs `docker login dhi.io` first, since it uses Docker Hardened Images. See [docs/infra.md](docs/infra.md), [docs/auth.md](docs/auth.md), [docs/lexicon.md](docs/lexicon.md), [docs/pds.md](docs/pds.md) and [docs/plan.md](docs/plan.md).
