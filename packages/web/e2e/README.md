# e2e — the SPA in a real browser, against the real bundle (Puppeteer)

Drives the **running Compose bundle** in headless Chrome: nginx serving the built
SPA at `/` and the API at `/api` on one origin, the real server image, its real
Postgres (UI-6, register X5). Nothing is mocked and nothing is served from a dev
server — the cookies, the CSRF and same-origin checks and the SSE proxy are the
deployed ones. Kept apart from `npm test` so it never blocks the unit suites.

```bash
docker compose --profile web up -d --build --wait   # from the repo root
npm run e2e -w @cafe/web
```

- `globalSetup.ts` — finds the bundle (`E2E_URL`, default `http://localhost:8080/`)
  and its admin (`E2E_ADMIN_USERNAME` / `E2E_ADMIN_PASSWORD`, else
  `BOOTSTRAP_ADMIN_*` from the root `.env`, as `ops/smoke.sh` does). It starts
  nothing, and **fails — never skips —** when the bundle or the admin is missing.
- `support.ts` — a fresh browser context per device (its own cookies), text
  waiters (case-insensitive: CSS uppercases labels), logo gestures and holds, the
  register flow, and fixtures made **through the API** — a staff account to sign
  in with — that `cleanUp()` deletes again after each file.
- `*.e2e.ts` — `welcome`, `card` (register, remembered on return, delete),
  `staff` (sign-in), `live` (two devices: a stamp lands on the open card without a
  reload; an admin's deletion reaches it), `install` (UI-7: Chrome's own
  installability check, and a till that keeps one camera for a visit to the scan
  screen, paused between lookups —
  on Chrome's fake capture device, `launchBrowser({ camera: true })`), `regression`
  (the reference bug list).

**Use a development or CI bundle, never production:** the suite creates cards and
staff accounts (uniquely named, deleted afterwards — deleted cards stay as
tombstones, as every deleted card does).

Puppeteer downloads its Chrome on `npm install`.
