# Running the bundle

Operational notes for the Docker Compose deployment. Architecture is in
[`../README.md`](../README.md); the build plan is
[`../docs/BACKEND-PLAN.md`](../docs/BACKEND-PLAN.md).

---

## What is in the bundle

| Service | What it is | Published |
|---|---|---|
| `db` | `postgres:16-alpine`, state in the `db-data` named volume | no |
| `migrate` | one-shot: applies migrations, then creates the first admin | no |
| `api` | the Fastify server on emitted `dist/`, non-root | `127.0.0.1:3000` |
| `web` | nginx serving the SPA and proxying `/api` — **behind a profile**, see below | `:8080` |
| `mailpit` | dev override only: catches every outbound mail | `127.0.0.1:8025` |
| `backup` / `restore` | profile-gated jobs, not long-running services | no |

**`web` builds and works, but is still behind a profile.** It was put there
because Phase 6 left the SPA unable to compile; it has compiled since UI-2, and
since UI-6 the Puppeteer e2e suite drives it through this bundle
(`docker compose --profile web up -d --build --wait`, then
`npm run e2e -w @cafe/web`). Plain `docker compose up` still brings up only the
database and the API, published on loopback so it can be probed. Removing
`profiles: ['web']` from `compose.yml` is UI-8's (register X8).

---

## First run

```bash
cp .env.example .env         # then fill in POSTGRES_PASSWORD and the BOOTSTRAP_ADMIN_USERNAME/_PASSWORD pair
docker compose up -d
docker compose logs -f migrate     # "Created the first admin account: <username>"
curl -s http://127.0.0.1:3000/readyz
```

`migrate` runs to completion before `api` starts, and both halves of it are
idempotent — it applies nothing on a redeploy, and the bootstrap is a no-op once
any admin exists, so it can never reset a live credential back to the
environment's.

**Without the `BOOTSTRAP_ADMIN_*` values the stack comes up with nobody able to
sign in**, because every staff route is admin-tier and there is no way to create
the first account over HTTP. The migrate container warns loudly rather than
failing, so a deploy that only needed a schema change still succeeds.

### TLS

The bundle speaks plain HTTP and the session cookies are `Secure`, so it will
not work over HTTP in production — by design (`env.ts` refuses
`COOKIE_SECURE=false` under `NODE_ENV=production`). Put Cloudflare or a
host-level reverse proxy in front of `web`. The API runs with `trustProxy`, and
nginx forwards `X-Forwarded-For` / `X-Forwarded-Proto`, so client addresses in
the logs and the rate-limit buckets are the real ones. It forwards the browser's
`Host` **with its port** (`$http_host`): the same-origin check compares it with
`Origin`, and on any port but 443 a port-less `Host` refused every write from a
browser (fixed in UI-6). A front proxy must pass `Host` through unchanged too.

---

## Setting up the till

The till is the same app the customers use; it becomes the till when staff sign
in. Each till device needs a one-time setup so the camera is not asked for over
and over (register S5, SCOPE-DECISIONS §4.1). The camera also needs HTTPS (see
TLS above), or `localhost`.

1. **Install it as a home-screen app.** On an iPhone or iPad, open the café's
   address in Safari, then Share → **Add to Home Screen**, and from then on open
   the till from that icon. On Android, Chrome's menu → **Install app**. It runs
   full screen, and the triage's expectation (§4.1) is that iOS keeps an
   installed app's camera grant rather than asking again — not yet confirmed on
   a device. **The camera works inside an installed app only from iOS 16.4;**
   below that, skip this step and keep the till in Safari.
2. **Or, in Safari, allow the camera once:** the page menu at the left of the
   address bar → **Website Settings** → Camera → **Allow**. Safari then opens the
   camera without asking. This is the fallback for a device older than iOS 16.4.
3. **Sign in on the installed app**, with **Remember this device** (30 days). If
   the installed app opens on the welcome screen rather than the counter, it did
   not take Safari's sign-in with it: sign in there once.

What the till does with the camera: it opens it when the scan screen opens and
**pauses** it — never closes it — while a looked-up card is on screen, so "Scan
next" and "Scan again" go back to the same camera and cannot prompt. It
**closes** it, and the camera light goes out, when staff leave the scan screen —
which a saved commit does, returning to the counter — or the till locks or
switches app. So each customer served to the end opens the camera afresh. That
is by design (§4.1: release it freely once a re-prompt costs nothing), and steps
1 and 2 are what make it cost nothing. Without either, Safari may ask each time.

The install tags apply to the whole app, so a **customer** can add their card to
the home screen too. If iOS keeps the installed app's cookies apart from
Safari's, as it has done, their card will not be remembered there: the app
opens on the welcome screen, and "I already have one" gets the card back by
email. Not yet tried on a device.

---

## Development

```bash
docker compose -f compose.yml -f compose.dev.yml up
```

The API runs from source under `tsx watch`; mail goes to mailpit's inbox at
<http://localhost:8025>; Postgres is on `127.0.0.1:5432`; the session cookies
drop `Secure` so a plain-HTTP page can receive them.

One thing it does not watch: editing `packages/shared` needs
`npm run build -w @cafe/shared`, because `@cafe/shared` resolves through its
`exports` map to `dist`.

To run the **real runtime image** on a devbox instead (`docker compose up -d --wait`, with the
root `.env` pointing `ALLOWED_ORIGINS` / `APP_URL` at a host Vite server and `MAIL_SMTP_URL` at a
host mailpit), see [`../README.md`](../README.md) → "Running it".

---

## Health

- **`/healthz`** — liveness. Answers as long as the process is up and
  deliberately never touches the database, so a database blip cannot get a
  healthy API process killed.
- **`/readyz`** — readiness. 503 when the database is unreachable. This is what
  the container healthcheck uses and what `web` waits on.

`SIGTERM` drains in-flight requests, the background mail sender and the open SSE
streams before the pool closes (`installShutdownHandlers`); `stop_grace_period`
is 30s, which is far more than it needs.

---

## Smoke test

```bash
ops/smoke.sh                      # or: ops/smoke.sh https://cafe.example
```

Sixteen assertions against a **running** bundle, over HTTP: liveness and
readiness, the bootstrapped admin signing in, both cookies being set, a mutating
request without the CSRF header being refused, a cross-origin sign-in being
refused, a card registering, resolving by its token, being credited by staff, the
same idempotency key replaying instead of double-writing, and the balance derived
from the ledger coming back as 1 rather than 2.

It reads the admin credentials from the `.env` beside `compose.yml`, so after a
`docker compose up` it runs with no arguments. Needs `curl` and `jq`.

This is the check to run after changing anything about the deployment — a proxy,
a certificate, an environment variable — because it exercises the parts that a
unit test cannot reach: the emitted `dist/` inside the container, the real cookie
flags, and the database the `migrate` container actually built. CI runs it on
every commit against a bundle brought up from an empty volume.

---

## Backups

```bash
docker compose --profile backup run --rm backup
```

Writes a compressed `pg_dump` custom-format file to `BACKUP_DIR` (default
`./backups`), verifies it is readable with `pg_restore --list`, and prunes to the
newest `BACKUP_KEEP` files. A dump in progress is named `.partial` and only
renamed on success, so an interrupted run never leaves something that looks like
a good backup.

Schedule it from the host — a container that sleeps between runs is a worse cron
than cron:

```cron
17 3 * * *  cd /srv/cafe-loyalty && docker compose --profile backup run --rm backup >> /var/log/cafe-backup.log 2>&1
```

**Copy the dumps off the machine.** A backup stored beside the database it
protects survives everything except what actually happens.

Not to be confused with the admin `GET /export` route: that blanks every
credential and omits recovery codes, because a snapshot travels to laptops and
cloud drives. It is a config-and-ledger export, and a restore from it cannot
restore sign-in. `pg_dump` is the backup.

---

## Restore

Destructive — it replaces the entire contents of the target database.

```bash
docker compose stop api
RESTORE_CONFIRM=yes docker compose --profile restore run --rm restore cafe_loyalty-20260916T105655Z.dump
docker compose start api
```

The script refuses without `RESTORE_CONFIRM=yes`, verifies the dump before
touching anything, drops and recreates the `public` schema rather than relying on
`pg_restore --clean`, and prints row counts at the end.

There are no down-migrations in this system. This is the entire recovery story,
which is why the drill below is meant to be **performed**, not read.

### The drill

```bash
ops/drill.sh
```

Backs the live database up, restores the dump into a **scratch** database, and
asserts the things a row count does not prove — then drops the scratch database
again. The live one is never written to, so a failed drill costs nothing, which
is what makes it safe to run this often. CI runs it on every commit.

What it asserts:

1. Every table came back with the same row count, **and the ledger still sums to
   the same number.** The balance is summed from the ledger, never stored, so
   this is the assertion that the history restored coherently rather than merely
   completely.
2. **The append-only triggers came back.** `UPDATE loyalty_transactions` and
   `DELETE FROM audit_log` must both be refused. They are restored as post-data
   objects, so a restore that loaded every row and stopped short would leave a
   mutable ledger that looks perfectly healthy.
3. **The constraints came back.** A second active card on an existing address
   must hit `customers_email_active_key`.
4. **The credential digests came back**, as argon2id, for every account.

What it does **not** cover, and what the manual drill below is still for: a real
sign-in and a real commit *through the API* against the restored data. That needs
the bundle re-pointed at the scratch database. Assertion 4 covers most of the
risk — if the digests were missing, the café would discover it at the counter —
but it is not the same as watching someone sign in.

### The drill, by hand

Restore into a scratch database rather than over the live one, so a failed drill
costs nothing:

```bash
docker compose --profile backup run --rm backup
docker compose exec db createdb -U "$POSTGRES_USER" cafe_drill
RESTORE_CONFIRM=yes PGDATABASE=cafe_drill \
  docker compose --profile restore run --rm -e PGDATABASE=cafe_drill restore <file>
```

Then check the four things that a row count alone does not prove:

1. **The append-only triggers came back.** `UPDATE loyalty_transactions SET points = 99;`
   and `DELETE FROM audit_log;` must both be refused. They are restored as
   post-data objects, so a restore that loaded the rows and stopped would leave a
   mutable ledger that looks perfectly healthy.
2. **The constraints came back.** Inserting a second active card on an existing
   email must hit `customers_email_active_key`.
3. **Sign-in works.** The argon2id digests are in the dump; if they were not, the
   café would discover it at the counter.
4. **The ledger continues.** Commit one point against a restored card and check
   the derived balance moves by one. The balance is summed from the ledger, not
   stored, so this is the assertion that the history restored coherently.

**Last performed by hand: 2026-09-16** (Phase 8), against PostgreSQL 16.13 with
the scripts in this directory. Since Phase 9 the automated drill above also runs
on every commit, so the answer to "when was the restore path last exercised?" is
no longer a date somebody has to remember to update. A card with 9 accruals, a minted `unspent` reward, 10
ledger rows and 12 audit rows was dumped and restored into an empty database:
every count matched, both append-only triggers and the unique-email constraint
refused their test mutations, the bootstrapped admin signed in, and a commit
against the restored card took the derived balance from 0 to 1. Sessions restore
too and are stale but harmless — they expire, and the epoch check and idle lock
apply to them as normal.
