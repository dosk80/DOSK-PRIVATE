# Security Import from Zao 2.5 - Design

Date: 2026-12-16
Target: AZRIEL V1 (`Dosk-pp78-main`)
Reference: Zao 2.5 tree at `E:\Zao2\Zao2.3.1\Zao2.3.5\Zao2.3.5`

## Intent and why

The target bot advertises ~20 protection layers but only ships 3 real ones, has
no cookie/session guard, no crash fingerprinting, no instance lock, and a
dashboard that can be used to read session cookies and write arbitrary files.
The reference bot (Zao 2.5) has a mature, battle-tested security stack. We port
that stack, adopt its FCA stack (with E2EE), and harden the dashboard, so the
target becomes as resilient as the reference without inheriting the reference's
bad habits (it tracks live credentials in git).

## Goals

1. FCA: switch from `@anbuinfosec/fca-unofficial` to the reference stack:
   `@vangbanlanhat/fca-unofficial` + `fb-messenger-e2ee`, with E2EE enabled.
   Keep the target's cookie-format normalization, UA pool, typing helpers and
   media helpers on top.
2. Port every standalone security module from `ZAO-ENGINE` that does not
   depend on Zao's `main.js` command architecture, adapted to the target's
   GoatBot-style globals.
3. Wire the ported modules into `Azriel.js`, `index.js`, `handlerEvents.js`.
4. Harden the existing dashboard (auth, file API, secret exposure, CORS).
5. Remove the vaporware protection-layer list so the loader only reports real
   modules.

## Non-goals

- No port of Zao's web panel (442 KB, depends on missing pieces). We harden the
  existing dashboard instead.
- No port of Zao's commands or its handler/command format.
- No copying of the reference's committed credentials, session files, Signal
  device stores or `Fca_Database`.
- No at-rest encryption of the whole project (not asked for; separate task).

## Constraints

- Node >= 22 (already required by the reference FCA/Signal stack; local Node is
  22.23.4). The target currently declares >= 18 and must be bumped.
- Target has no `node_modules` and no lockfile; dependencies must be installed.
- Runs on Windows for development and Railway (Linux) in production.
- The target's runtime contracts are `global.GoatBot`, `global.config`,
  `global.log`, `global.api`; the ported code must use them.
- No test suite exists in the target; verification is `node --check` plus a dry
  boot.

## Approaches considered

- **FCA**: (a) switch to the reference package and port its shim/client/adapter;
  (b) keep the current package and only borrow Zao's session logic; (c) leave
  FCA alone. Chosen: (a), extended with the E2EE adapter.
- **Scope**: (a) port all standalone security modules; (b) core resilience
  only; (c) full engine migration. Chosen: (a). (c) would effectively replace
  the bot and its commands.
- **Dashboard**: (a) harden the existing server; (b) port Zao's panel auth
  shell; (c) leave it. Chosen: (a).

## Design

### 1. FCA stack

- `package.json`: remove `@anbuinfosec/fca-unofficial`; add
  `@vangbanlanhat/fca-unofficial ^1.4.10`, `fb-messenger-e2ee ^0.1.12`,
  `mqtt`, `ws` if not transitive. Bump `engines.node` to `>=22`.
- `Azriel-fca/index.js` is rebuilt around `@vangbanlanhat/fca-unofficial`,
  keeping the existing cookie normalization (5 formats), UA pool, typing
  helpers, thread-info cache and `api.azriel` media extensions.
- Port from `ZAO-ENGINE`:
  - `fca_shim.js` -> `Azriel-fca/shim.js` (recreate `api.ctx`/`defaultFuncs`)
  - `fca_client.js` -> `Azriel-fca/client.js` (namespaced facade)
  - `refresh_backoff.js` -> `Azriel-fca/refreshBackoff.js`
  - `thread_info_sync.js` -> `Azriel-fca/threadInfoSync.js` (best effort)
  - `fca_e2ee_adapter.js` -> `Azriel-fca/e2ee.js` (E2EE bridge), with
    `settings.e2ee.enabled = true`, per-account device store under
    `.nexca/devices/<userID>.json`, serialized reconnect supervisor and
    `zao:session_dead` signal mapped to the session hold.
- Login path in `Azriel.js` uses the new wrapper; listener chain stays
  MQTT -> merged E2EE listener -> HTTP fallback -> custom poller.
- Risk: API differences between the two fca forks. The shim isolates them; the
  poller fallback remains.

### 2. Security modules

Ported (adapted to `start(api)` / target globals), under `src/protection/`:

| Target file | Source | Role |
|---|---|---|
| `security.js` | `ZAO-ENGINE/security.js` | appstate validation, file hardening |
| `sessionGuard.js` | `session_guard.js` | guarded cookie persistence, renewal, mirror to alt/override |
| `sessionHold.js` | `session_hold.js` | persisted checkpoint hold with escalating waits |
| `instanceLock.js` | `instance_lock.js` | single-instance lock |
| `watchdog.js` | `watchdog.js` | memory/event-loop/listener/E2EE watchdog |
| `resilience.js` | `resilience.js` | failure classification, backoff, log redaction |
| `crashFingerprinter.js` | `crash_fingerprinter.js` | crash signatures persisted, admin alerts |
| `autoLockGuard.js` | `auto_lock_guard.js` | raid auto-lock, progressive durations |
| `logFilter.js` | `log_filter.js` | suppress FCA log spam |
| `dedup.js` | `dedup.js` | message dedup with TTL |
| `retryRead.js` | `retry_read.js` | retry transient read failures |
| `refreshBackoff.js` | `refresh_backoff.js` | 10-min backoff around dtsg refresh |
| `ownerGuard.js` | `owner_guard.js` | owner promoted on join/admin events |
| `naturalPresence.js` | `main.js` presence pulse | online/offline jitter |
| `antiDetection.js` | `main.js` UA rotation + sleep hours | behavior realism |
| `connectionJitter.js` | `listener.js` backoff | reconnect jitter |
| `humanTyping.js` / `typingVariator.js` | handler typing delays | typing realism |
| `humanReadReceipt.js` | mark-read logic | delayed read receipts |
| `sessionRefresher.js` | `session_guard.startRenewal` | renewal wrapper |

`Azriel.js`'s protection list is reduced to modules that actually exist; the
hard-coded `protection: 20` dashboard value and the fake count line are
replaced by a real count.

Integration points:
- `Azriel.js`: log filter first; instance lock before login; session hold check
  before login/restart/ping; session guard after login; watchdog and
  behavior modules after listener start.
- `handlerEvents.js`: auto-lock guard, dedup module, existing rate limiter.
- `index.js`: supervisor stays; in-process watchdog is additive.

### 3. Dashboard hardening

`src/dashboard/server.js`:
- Login rate limit (5 failures / 15 min / IP) and constant-time comparison.
- Tokens no longer accepted via query string; only headers.
- `/api/config` and any file-serving API redact `dashboard.password`,
  `facebookAccount.password`, and refuse `account.txt`, `appstate/alt/override`,
  `config.json`, `.env`, `.nexca`.
- CORS restricted to same origin; basic security headers.
- Password may come from `DASHBOARD_PASSWORD` env; config remains supported.
- File editor allowlist reduced to source paths (`.js`, `.md`, `.json` under
  `src/`, `Azriel-fca/`, `docs/`).

### 4. Config changes

New keys under `protection` in `config.json`: `sessionGuard`, `sessionHold`,
`watchdog`, `autoLock`, `presence`, `userAgentRotation`, `sleepHours`,
`logFilter`, `instanceLock`, `e2ee`. Defaults mirror the reference settings.

## Builder-check decisions

Settled after review (kept explicit so the plan can rely on them):

1. **Verification**: no live Facebook session is used while porting. The
   acceptance path is `node --check` on every file, a credential-less dry boot
   (dashboard stays up), and porting the reference's unit tests for
   `session_guard`, `session_hold`, `watchdog`, `e2ee` and `fca_shim` where the
   target's layout allows. A live login test is the owner's job after deploy.
2. **Scope is the dependency closure**: porting a module includes its
   transitive dependencies (`ZAO-ENGINE/utils.js`, `fast_add.js`, etc.) and
   extracting behavior that lives inside `main.js`/`handler.js`/`listener.js`
   (presence pulse, UA rotation, sleep hours, typing delays, read receipts).
   A module that cannot load is not ported.
3. **Cookie store**: `account.txt` stays canonical (the dashboard upload and
   `fs.watch` relogin depend on it). `sessionGuard` mirrors go to `data/`
   (`cookie-overrides.json`, backups). Guard writes go through the existing
   `_selfWrite` suspend flag so `fs.watch` does not trigger a relogin loop.
4. **Runtime state**: under `data/` and `.nexca/` (E2EE device store),
   gitignored. On Railway these must live on a persistent volume or E2EE
   identity/hold state is lost each redeploy - operational note for the owner.
5. **Restart ownership**: the watchdog is the single restarter. `mqttHealthCheck`
   becomes a signal source (feeds MQTT inactivity into the watchdog) instead of
   restarting on its own; `keepAlive` stays ping-only. Session holds always win
   over restarts.
6. **Config precedence**: legacy keys (`stealth`, `rateLimit`, `keepAlive`,
   `mqttHealthCheck`) are normalized into the new `protection` block at load:
   new key > legacy key > default. The dashboard and hot-reload keep working on
   both.

## What is left to the builder

- Exact fca API differences and shim coverage.
- Which of the thin behavior modules are worth keeping if the underlying fca
  API lacks a feature.
- Windows-specific no-ops (chmod) are accepted.
- Ordering of module startup and hold checks.
