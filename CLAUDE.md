# CLAUDE.md — Café Loyalty

Operating rules for agents working in this repo. Keep this in context; keep it short. Full detail lives in `docs/SPEC.md` — read it before implementing.

**Orientation for a new agent:** read `docs/STATUS.md` first for the *current
state* of the implementation (what exists, where, what's stubbed), `README.md`
for architecture + diagrams, then `docs/SPEC.md` for the authoritative spec. The
concrete subagent definitions live in `.claude/agents/`.

> ### ⚠ ACTIVE INITIATIVE — the UI pass
> **The backend is COMPLETE.** Every [`docs/BACKEND-PLAN.md`](docs/BACKEND-PLAN.md) phase is done —
> Fastify + PostgreSQL + Docker Compose, CI green, 439 server tests, 0 type errors in
> `@cafe/shared` and `@cafe/server`. The architecture sections below now describe what is
> **actually built**; they were rewritten in Phase 11 and no longer need a warning.
>
> **The live initiative is [`docs/UI-PLAN.md`](docs/UI-PLAN.md)** — the phases making `@cafe/web`
> compile against the API, specified by [`docs/UI-RECONCILIATION.md`](docs/UI-RECONCILIATION.md)
> (37 rows of backend-vs-UI conflict). **The maintainer answered the open decisions on 2026-10-03**
> — S1, X2, P6, P7, X5, X7 are all Settled and a new row, A7, was added — so nothing blocks the
> plan; a fresh session picks up the first unchecked box in UI-PLAN §2. The headline decision: the
> staff device is a **shared till**, so **the PIN and the idle lock are removed** — the **server
> and port half is done (UI-1b, 2026-10-04)**: no `/auth/unlock`, no `IDLE_LOCK_MS`, no `pin_hash`,
> no `BOOTSTRAP_ADMIN_PIN`; a session ends only at its TTL, on disable/delete, or on "Sign out all
> devices". The branch is **tagged `backend-v1`** (tagged, not merged — SCOPE-DECISIONS §6.6). The
> **SPA half is done too (UI-2, 2026-10-04)**, **UI-3 (the screens whose behaviour the backend
> changed) is done, 2026-10-04**, **UI-4 (error and offline states on screen) is done,
> 2026-10-04**, **UI-5 (liveness: the SSE subscriber) is done, 2026-12-01**, **UI-6
> (environment, serving, e2e) is done, 2026-12-01**, and **UI-7 (camera permission + home-screen
> install) is done, 2026-12-01 — UI-8 (close the gates) is next**.
>
> **`@cafe/web` is no longer red (UI-2, 2026-10-04):** 0 TypeScript errors, all 55 test files load
> and pass (**544 tests = 47 `ui` files / 469 + 8 `live` files / 75**, after UI-7), and
> `npm run build -w @cafe/web` produces a bundle — the first since Phase 6. `@cafe/shared` is
> 85 tests, `@cafe/server` 439. Services were reshaped to the routes (none writes
> audit or sends mail; the routes do both). The gate is now **all three suites + their `tsc`**
> (CI's `web` job stays `continue-on-error` until UI-8). `packages/web/vitest.suites.ts` defines
> two projects: **`ui`** (jsdom; needs nothing running — `npx vitest --project ui`) and **`live`**
> (`tests/live/`; the service and `ApiStore` suites run against the real server and a test Postgres,
> and **fail, never skip,** without one). Run the SPA suite under **Node 22** — Node 25's built-in
> `localStorage` breaks jsdom. Green is not "works": error and offline states are on screen (UI-4:
> `ui/common/failure.ts` maps every `ApiError` to one sentence at the point of action, **no failure
> toasts**, only a `Refusal`'s message is shown verbatim) and the card and the counter refresh live
> (UI-5: `ui/common/useChanges` over `services.changes`, re-reading through the quiet
> `services.background` — a re-read nobody asked for fails silently). **UI-6** drives it in a real
> browser: `npm run e2e -w @cafe/web` runs Puppeteer against a **running Compose bundle**
> (`docker compose --profile web up -d --build --wait`; nginx at `:8080`, the admin from the root
> `.env`) and fails, never skips, without one — 17 specs, green, including a stamp landing on an
> open card from a second device and (UI-7) a till keeping one camera for a visit to its scan
> screen. Its first run found that nginx forwarded a port-less `Host`, so every browser write on
> `:8080` was `403 forbidden_origin` (register X9, fixed). The Vitest
> workspace file is **`vitest.suites.ts`** — Vitest 2.1 auto-detects `vitest.projects.*` and it was
> hijacking the e2e config. `npm run seed:dev -w @cafe/web` seeds a running backend.
> **UI-7** made the app installable (`public/manifest.json`, icons redrawn from `LogoMark` by
> `npm run icons -w @cafe/web`, the iOS tags) — the one-time setup §4.1 chose as the root fix for
> the camera re-prompt — and `qr/scan.ts` has `pause()`/`resume()`: `Scan` keeps **one camera per
> visit**, paused while a card is on screen, released on leaving the screen (which a saved commit
> does) or a hidden page. Never go back to stopping it per read. Setup: `ops/README.md` → "Setting
> up the till". Open: customers can install it too (UI-PLAN UI-7 → "Not done here").
>
> **⚠ The `## UI` section below still describes deleted things.** UI-0 (done, 2026-09-16) deleted
> the **Prototype panel and its `DevTrigger`**, the **pairing flow** (`PairingContext`,
> `PairDevices`, `/pair`), the **wallet button**, the admin **Export activity** workflow and the
> admin **stat tiles**; **UI-2 (done, 2026-10-04) deleted the PIN** (S1/A7) — `PinPad`, the
> **Unlock screen**, `AuthContext.unlock`, the **5-minute idle lock**, "reset PIN", the PIN on Add
> profile, and **step-up PIN re-auth** (now `ConfirmSheet`, a plain confirmation) — plus the
> `RecoverConsume` link landing. The bullets below about all of these are history, not instructions,
> and the files they name are gone. The two bullets that were still live code awaiting UI-3 — the
> two-entry card menu and auto-advancing to the scanner — **are fixed (UI-3, 2026-10-04)** and are
> annotated in place below, as is the account-popover bullet. **UI-4 (2026-10-04)** changed two more
> live bullets, annotated in place: `ConfirmSheet` now shows a failed confirm inside the sheet, and
> Scan's commit flow has new states. UI-9 rewrites the section.
>
> **Scope is [`docs/SCOPE-DECISIONS.md`](docs/SCOPE-DECISIONS.md)** — the 123-feature triage
> (2026-09-02, questions closed 2026-09-15) plus the later decisions in its §6: the two from
> 2026-09-16 (the backend leads and the UI follows with the backend as ground truth; the IndexedDB
> prototype is retired) and the 2026-10-03 batch (shared till and no PIN; plain-confirmation
> step-up; service tests against the real server; tag, don't merge). Where it and this file
> disagree, it wins; §5 lists every rule it overrode.

**Completed initiatives + handoff (read if continuing across cleared-context sessions):**
`docs/REWARDS-PLAN.md` (rewards-as-objects — Appendices C+D + multi-reward) and
`docs/INTEGRITY-PLAN.md` (Appendix E — staff integrity & observability) are the phase-by-phase
build plans for the two reworks; **both are complete**, and each carries its decisions and a
progress checklist. Appendix E **supersedes** the rewards rework's 5-second post-commit undo with
a 3-second pre-commit hold. `docs/COLLAB-NOTES.md` captures the maintainer's preferences, the
assistant's operating conventions, and the iOS/deploy/IndexedDB gotchas.

---

## What this is
A single-café digital loyalty system. Staff scan a customer's QR and commit loyalty points; customers collect points and earn rewards. **The system never touches money.**

**It is now server-backed.** A React SPA talks to a Node + Fastify + PostgreSQL API, shipped as a Docker Compose bundle. The static-prototype era is over: browser storage, device pairing and the GitHub Pages demo were all deleted in Phase 6. The SPA compiles and builds again as of UI-2 (2026-10-04) but is still being reconciled with the API — see the UI pass.

## Goals
1. A working system on real devices: customer phones and a staff till, against a real server.
2. Clean, conventional, well-organized code split by functionality.
3. Minimal personal data — **name and email only**, both required (SCOPE-DECISIONS §2.1), nothing else collected.

> Two original goals are **retired**, not merely amended. *"Fully working prototype, demoable on a phone"* — the prototype is deleted and there is no demoable build until the UI pass lands. *"Architecture portable to production with no UI/service rewrites"* — the maintainer revoked that promise on 2026-09-16; it succeeded at the port boundary and the UI is now being rewritten against the API deliberately.

## Non-negotiable architecture rules
- **Ports & adapters.** The app codes against interfaces in `packages/shared/src/ports/`. UI talks to `services/` only — **never** to adapters or storage directly. **There are three ports, not five:** `DataStore`, `IdentityStore`, `Mailer`. `Transport` and `WalletProvider` were **deleted** (triage §1) along with every adapter behind them.
- **`DataStore` is async (returns Promises) everywhere.** The async-from-day-one rule did its job — the IndexedDB→HTTP swap needed no call-site change at the port boundary. Never write synchronous storage access.
- **`DataStore` is split by trust.** The client-facing port carries only what a browser may call; `TrustedStore` carries what only the server may do (audit writes, recovery codes). A client-writable audit log is not an audit log.
- **`Mailer` port**: `NoopMailer` is the only client adapter — **the routes are the only sender**. Real mail is `packages/server/src/mail/` (SMTP via `nodemailer`; mailpit in dev). `EmailJsMailer` is deleted; it shipped its key in the bundle.
- **`IdentityStore` port**: the adapter is **`ServerIdentityStore`** (`get` → `GET /me`, `set` → `PUT /me`, `clear` → `DELETE /me`) — the device is bound by a server-set HttpOnly cookie, the only thing that survives iOS tracking prevention. `LocalStorageIdentityStore` is **deleted** (UI-3, 2026-10-04); do not restore it.
- **Append-only ledger, not a counter+flag.** Balance and "reward available" are **derived** by summing `LoyaltyTransaction`s. Corrections are `reversal` entries — never destructive edits.
- **Identity = random opaque token.** The QR/pass holds a 128-bit random token. **Never** derive it from name/phone. No PII in the QR.
- **Name and email are REQUIRED** (SCOPE-DECISIONS §2.1), and email is unique per active card. Token-only accounts are gone. The token is still the *identity* — never derived from PII, never carrying it — but a card cannot exist without a contact address, because an unrecoverable card was worse than a private one.
- **Staff initiates the credit.** Customers can only *display*; only staff commit points/redemptions. This is the anti-fraud anchor.
- **Redemption is atomic** (check balance + write in one step) — no double-spend.
- **Every staff/admin action writes an audit entry** — naming the **account that was signed in**. The staff device is a shared till with no "who's on shift" picker (S1, 2026-10-03), so audit rows, the counter's "your last hour" and both alert detectors are per account, not per person at the till.
- **`domain/` is pure** — no I/O, no React, no browser APIs. It must be unit-testable in isolation.
- **No mocked customer workflows.** Every flow runs against the real server. No simulated dual-pane, no in-browser bridge, no fake store standing in for real device interaction. **There is no fake `DataStore` anywhere** — the SPA-tests exception was withdrawn on 2026-10-03 (P6). Screen and component tests stub at the **services** level (`vi.fn()` via `ServicesProvider`); service and `ApiStore` tests run against the real server and a test Postgres, and **fail, never skip**, without a database.

## Restraints / out of scope (do NOT build)
- No money handling of any kind (prepurchase, gift cards, stored value, payments).
- No gifting / suspended-coffee pool (phase 2, separate spec).
- No marketing automation, no advanced analytics (basic counts only), no native apps, no multi-tenant.
- Don't add dependencies or cleverness the spec didn't call for. Small and boring beats clever — it's what keeps this maintainable.

## Architecture (server-backed)

The SPA talks to the API over HTTP and nothing else. **`ApiStore` is the only `DataStore`**; there is no local database, no peer-to-peer channel and no device pairing — the server coordinates state centrally, which is what the pairing layer was standing in for.

- **Sessions are cookies.** HttpOnly, `SameSite=Lax`, server-side rows. Lifetime is the TTL — 30 days "remember me", 12 hours otherwise (`auth/sessions.ts`) — enforced **server-side**, not by a client timer. CSRF is a double-submit token on every mutating request. *The 5-minute idle lock and the PIN are gone from the server (S1; UI-1b, 2026-10-04) — a remembered session survives any amount of idle time — and are gone from the SPA too (UI-2, 2026-10-04); a remember-me hardening round is deferred.*
- **The actor comes from the session, never the request body.** "Staff initiates the credit" is enforced, not trusted.
- **Liveness is `GET /events`** — a one-way SSE stream carrying a `changed` signal scoped per customer and per till, with subjects derived from the session. It replaces the pairing layer's `dataVersion`. The client end (UI-5) is `adapters/http/ChangeFeed.ts` behind `services.changes`, opened by the `useChanges` hook only on the screens that listen (`Card`, `Panel`) — no provider, no `dataVersion`. A signal is never data: a screen re-reads through `services.background`, the same reads on `ApiClient.background()`, whose failures stay silent unless the session ended (X2). The feed resyncs on every `hello`, retries a refused stream with backoff, and is open only while the page is visible.
- **Deleted in Phase 6, do not restore:** `IndexedDbStore`, `adapters/sync/` (PeerJS pairing), `adapters/transport/`, `adapters/wallet/`, `EmailJsMailer`, `demoSeed`, the preset card tokens, the `VITE_TRANSPORT`/`VITE_DATASTORE`/`VITE_WALLET` flags, `isPrototype`, and the GitHub Pages workflow.

Run it with `docker compose up` (`compose.dev.yml` for development, with mailpit). The `web` service sits behind a Compose profile until UI-8 (the SPA now builds, but is not yet the definition of finished). The local devbox workflow (real image via `docker compose up -d --wait`, Vite proxying `/api`, opt-in `dev:local`) is in `README.md` → "Running it".

## Stack
- **Three-package npm-workspaces monorepo** (root `package.json` `workspaces: ["packages/*"]`; the
  root has no SPA dependencies or `vite`/`vitest` scripts of its own — it delegates via
  `npm run build|test|typecheck --workspaces` and `npm run dev -w @cafe/web`).
  **`@cafe/shared`** (`packages/shared/`) is the pure contract — `domain/` + `ports/` — resolved
  through its own `package.json` `exports` map (not a path alias), checked by a single strict
  compiler. **`@cafe/server`** (`packages/server/`) is the production backend. **`@cafe/web`**
  (`packages/web/`) is the prototype SPA. See `docs/STATUS.md` for phase-by-phase detail.
- SPA (`@cafe/web`): React + TypeScript + Vite, react-router (`HashRouter`), `qrcode` + `html5-qrcode` for the card QR and the till scanner, Vitest + jsdom, `puppeteer` devDep (e2e in `packages/web/e2e/`, driving the running Compose bundle — UI-6). **No** IndexedDB, `peerjs`, EmailJS or TURN: all four went in Phase 6.
- Production (target): same React frontend; **Node + TypeScript + Express/Fastify + PostgreSQL** backend; flat-rate VPS + Cloudflare. Apple Wallet updates need the backend (PassKit + APNs); Google Wallet via REST. Email via a server-side provider — **built** (`packages/server/src/mail/`, SMTP via `nodemailer`; mailpit in dev, SES/Brevo/Resend in production, all over one `MAIL_SMTP_URL`), which retires `EmailJsMailer` in the server build. The server runs on plain `node` against emitted `dist/` (`packages/server/tsconfig.build.json`), not `tsx`, outside `dev`.
- TypeScript throughout. The `packages/shared/src/domain/`, `packages/shared/src/ports/`, `packages/web/src/adapters/`, and `packages/web/src/services/` layers match `docs/SPEC.md §12`. The `packages/web/src/ui/` layout diverges (see STATUS.md divergences g, k) — record any further UI deviations there.

## UI
> **⚠ Stale bullets are listed in the box at the top of this file** — the PIN / `Unlock` / idle-lock / step-up bullets below were superseded by S1 and A7 (2026-10-03) and deleted from the code in UI-2 (2026-10-04); they are annotated in place.

- **Design system:** `packages/web/src/ui/theme/` — no monolith. Slices: `tokens.css` (design tokens: forest/sage/blush/cream/terra palette, Fraunces/DM Sans/DM Mono fonts, touch targets), `base.css` (reset, `.screen` shell, utilities, `bg-*` gradients, focus-visible ring, reduced-motion, `.card-hint`), `keyframes.css`. All imported once via `packages/web/src/ui/theme/index.css` in `main.tsx`. Do not restore the old `theme.css` / `styles.css` monoliths.
- **Shared components:** `packages/web/src/ui/components/<Name>/` — one folder per component (`Name.tsx` + `Name.css` + `Name.test.tsx`). Components: Logo, Heading, Button, Field, CupStamps, LoyaltyCard, Qr, Overlay, Toast, Slider, Sheet (+MenuRow +RecoveryLine), ContextBanner. (`WalletButton` went with the wallet seam in UI-0; `PinPad` went with the PIN in UI-2.) No business logic in components.
- **Structure:** `packages/web/src/ui/app/` — `LogoGestures` (logo tap/long-press handlers; replaces the old Shell), `AuthContext`, `EntryResolver`, `routes.ts`, `session.ts`. `packages/web/src/ui/screens/<area>/<Screen>/` — folder-per-screen (`Screen.tsx` + `Screen.css` + `Screen.test.tsx`); screen-scoped parts live in `_parts/` beside the screen. `packages/web/src/ui/common/` — ServicesContext, QrDisplay, PrivacyNotice, usePager, failure, useRetryCountdown, useChanges, useQuietRetry, usePageVisible. (`PairingContext`, `PairDevices` and `storageSnapshot` went with the pairing layer in UI-0; UI-5's `useChanges` owns the SSE connection, per screen; `QrScanner`, the pairing scanner, was deleted in UI-7 — the staff `Scan` screen drives `qr/scan.ts` itself.)
- **`AuthContext`** (`packages/web/src/ui/app/AuthContext.tsx`) manages the staff/admin session: `loginWithPassword` (first sign-in), `logout` (also calls `POST /auth/logout`), a boot-time reconcile against `GET /auth/session` (UI-3 — the client no longer compares epochs), and the remembered `lastUsername` for form prefill. *(`unlock` and the inactivity lock were deleted in UI-2.)* Replaces the old `SessionContext`. Guards use `useAuth` inside each screen — no `RequireAuth` wrapper.
- **Navigation:** no home dashboard. Recognized customer → `/card/:token` (hub). Unrecognized → `/welcome`. Signed-in staff → `/staff`; signed-in admin → `/admin` (home is **role-aware** in `EntryResolver`). Entry resolved by `EntryResolver` at `/`. Logo gestures (`LogoGestures`): **tap → home**; long-press (≥600ms) → staff/admin sign-in — the only two gestures, now that UI-0 deleted the hidden `DevTrigger` and the panel behind it. Visually-hidden keyboard path to sign-in. **No global "Staff sign-in" subtitle** in the layout.
- **Staff/admin auth:** accounts carry **name + username + password** (the PIN, `Unlock` and the idle re-auth were deleted in UI-2). Sign-in is **username/password** (`Login`); "Remember this device" keeps the login for 30 days, until sign-out. A non-remembered device prefills the last username. `name` is the display/attribution label (staff panel "on shift", admin activity log); it falls back to `username` when absent.
- **Admin = superset of staff.** An admin can do everything staff can (the counter/scan view at `/staff`, with a "Back to admin panel" link) **and** the admin view at `/admin` (stats, activity, alerts, account management). Both views have a **Sign out** button. The Admin panel lists **accounts** (name · username · type); tapping one opens a shared `Sheet` popover — enable/disable, reset password, **delete** (reset PIN was deleted in UI-2). (Appendix E removed that profile's activity history from this popover; per-account activity is reachable only via the admin **Export activity** workflow.) **Superseded in part (UI-3, A6):** on the signed-in account's *own* sheet, disable and delete are both disabled with a line saying why, and every failure shows inside the sheet (`role="alert"`), not as a toast. These per-profile actions are **not** step-up gated (a signed-in admin may perform them directly); program-config save and "Sign out all devices" now ask a plain confirmation (`ConfirmSheet`, no credential — A7; **UI-4:** `ConfirmSheet` catches a rejected `onConfirm` and shows the failure inside the sheet, staying open). **Add profile** creates a staff *or* admin account (name/username/password/role). Account deletion (`StaffService.remove` → `DataStore.deleteStaff`) refuses to remove the last admin or the signed-in account.
- **Staff counter commits behind a 3-second pre-commit hold** (Appendix E). The Scan screen **stages** a transaction and shows a blocking countdown of exactly what is about to be written (points · redemptions · rewards it will mint, previewed client-side via `mintFold`) with **Cancel** and **Commit now**. Nothing is written until the window elapses; the `idempotencyKey` is allocated at **stage** time so an early commit and the timeout can never double-write; on success the terminal ~~auto-advances to the scanner~~ — **superseded (UI-3, S2): it toasts and returns to the counter (`/staff`)**; "Scan next" is the deliberate path to another scan. **UI-4 added states:** an offline/server/rate-limited commit goes to **unsent**, keeping the staged transaction *and its `idempotencyKey`* (Try again re-sends the same key, no second hold; Discard warns the card may already show it); a partially refused redemption lands in **done**, naming what saved and what was refused; `over_cap` names the real limit. There is deliberately **no post-commit undo** — `LoyaltyService.reverse` remains the only correction path. Do not reintroduce `undo`/`undoCommit`/`planUndo`.
- **Activity is remembered, not broadcast** (Appendix E). Collection is unchanged — every staff/admin action is still audited — but there are **no ambient activity feeds**. The staff counter shows only the **signed-in actor's own last hour**, capped at 10 rows with no pager or "Load all"; the admin home has no cross-account feed; `StatDetail` is total + chart only; `AccountSheet` carries no per-profile history. Cross-account activity is reachable **only** through the admin **Export activity** sheet: a blank-by-default filter (range · actions · accounts incl. admins), a **required reason**, a downloaded JSON file, and an `audit.export` row recording the export itself. Don't add a browsable activity view back.
- **Exactly two suspicious-activity detectors** (`domain/alerts.ts`): **self-dealing** (same staff credits then redeems the same card within `selfDealWindowSec`, repeated `selfDealCount`+ times) and **repeat-target**. Both are fed attributed data — self-dealing pairs `loyalty.accrue`/`loyalty.redeem` **audit** rows, never the ledger (which no longer carries a `redemption` type). Thresholds live on `ProgramConfig` and are admin-editable in Configure → "Activity alerts". No role exemption; detectors **surface, never block**.
- ~~**Developer (Prototype) panel** (`ProtoPanel`)~~ — **deleted in UI-0**, with `DevTrigger` and the `isPrototype` gate: there is one store, one mail sender and one identity mechanism, so there is nothing left to switch. Historical description: stripped to exactly three centred controls, in order — **QR**, **Scan to pair**, **Reset**. **Scan to pair** opens the camera **inline in the panel** (`QrScanner autoStart`, mirroring the staff scan's in-view camera) — no modal, and pairing uses `joinAs(id, { redirect: false })` so it never navigates away. No demo-card jumping or view-jumping: every prototype card starts at zero; registration just rotates which preset token is handed out.
- **Reward threshold: 9** (`pointsPerReward: 9` in seed) — nine purchases earn the reward. The card **displays a fixed 10-stamp grid** (`CupStamps showcase`): **9 earnable cups plus the FREE reward cup, which is pre-stamped** as the prize. There is **no welcome cup** — the first stamp is earned, not on the house — so a brand-new card shows 1 of 10 lit and "9 more for a free coffee". The counter reflects the displayed cups (`filled + 1` / `total + 1`), not the raw threshold. No "Gold" tier badge.
- **Card "⋯" menu** (`CardMenu`) — **superseded (UI-3, 2026-10-04): one entry, "Delete my card"**, a 3-second hold whose copy says the email is then free for a new card; the remember/remove row, its recovery-aware copy and the remove confirmation are deleted. Historical text: two entries — remember/remove-from-device and delete. Tapping redraws into a red-tinted confirmation. Remove copy is **recovery-aware**: a token-only card warns it'll be lost and gates REMOVE behind a **3-second hold** (`HoldButton`, expanding red fill, selection disabled); a recoverable card explains how to get it back and removes on a single tap. Deletion is always a 3-second hold.
- **Popovers** (`Sheet`, `Overlay`): lock background scroll while open; the `Sheet` is **drag-to-dismiss** (pull the grab handle down) and scrolls its own content when taller than the screen. Tapping outside closes. `MenuRow`s show a label line + an explanation line, both in the app sans font.
- Plain, active-voice, **consistent** labels: "Add points" not "Submit"; the "Redeem" button yields a "Redeemed" confirmation. Name things by what the user controls, not system internals. Errors say what happened and how to fix it.

## Coding standards
- Strict TypeScript; no `any` in domain/ports.
- Unit-test all of `domain/` and the core service logic (Vitest).
- Never log PII (name/email/phone) — not in console, not in errors.
- Keep modules focused and self-descriptive; one job per file.
- Composition root (where adapters are chosen) is the only place that names a concrete adapter.

---

## Subagent workflow (keep context clean and minimal)

Five roles. The point is that each agent holds only what it needs; deep work is delegated so no single context bloats. Concrete, runnable definitions live in `.claude/agents/` — keep them and this summary in sync.

### Orchestrator
- Owns the plan. Reads `SPEC.md`, decomposes work into small, well-scoped tasks, and sequences them (ports → domain → adapters → services → ui → CI).
- Delegates each task; holds only **summaries** of results, not full transcripts.
- Integrates outputs, keeps the plan/checklist current, decides what's next.
- Does not write feature code directly — it coordinates.
- **Closes the loop on docs:** after integrating a change that affects features, architecture, status, or conventions, hands a one-paragraph change summary to the **Scribe**.

### Explorer (read-only recon)
- Answers "where is X / how does Y work / what's the current state / does this already exist."
- Gathers the minimal context a task needs so the implementer doesn't burn budget exploring.
- Produces tight findings (files, signatures, relevant snippets) — no edits.

### Implementer
- Takes one well-scoped task + the explorer's context and writes the code.
- Stays within the task boundary; follows the architecture rules above; writes tests for domain/service work.
- Returns a concise summary of what changed and why — phrased so it can be handed straight to the Scribe (what changed, where, user-visible or architectural impact).

### Reviewer
- Checks implementer output against `SPEC.md` and these rules **before** integration.
- Verifies: ports respected (no UI→adapter calls), `DataStore` stays async, ledger append-only, no PII in QR/logs/URLs, the actor taken from the session rather than the body, audit written server-side, tests present and passing (**and not skipped** — the server suite and the SPA's `live` project fail without a database by design), file tree honored.
- Also checks that **docs were updated** when the change warranted it (README/STATUS/CLAUDE).
- Returns issues to fix or an approval.

### Scribe (documentation)
- Keeps `README.md`, `docs/STATUS.md`, `CLAUDE.md`, and the `.claude/agents/` definitions accurate as the code changes.
- **Receives a summary of what changed** and figures out *where* and *what* to update — the requester does not need to know the docs layout.
- Updates the SPEC §15 status table, feature list, diagrams, and "what's stubbed" notes; refreshes the `Last updated` line in `STATUS.md`.
- Does not change `docs/SPEC.md` (the authoritative spec); if reality diverges from the spec, it records the divergence in `STATUS.md` and flags it.
- Touches docs only — no feature code.

### Documentation rule (applies to every task)
A change isn't done until the docs reflect it. Any task that adds/removes a feature, alters architecture or a seam, changes conventions, or shifts acceptance-criteria status **must** end with a Scribe pass (or an equivalent doc update). Pure internal refactors with no external effect are exempt.

### Loop
`Orchestrator plans → Explorer gathers context → Implementer builds → Reviewer checks → Scribe updates docs → Orchestrator integrates → next task.`
Keep handoffs as small artifacts (task brief, findings, diff summary, review notes, doc-change summary), not raw history.
