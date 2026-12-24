# Security stack (imported from Zao 2.5)

Date: 2026-12-17

## What is active

- **FCA**: `@vangbanlanhat/fca-unofficial` + `fb-messenger-e2ee`, wrapped by
  `Azriel-fca/` (shim, namespaced client, dtsg backoff, E2EE adapter, fast add).
- **Session**: guarded cookie persistence (`sessionGuard`), checkpoint hold
  (`sessionHold`), single-instance lock, appstate validation.
- **Resilience**: in-process watchdog, failure classification + log redaction,
  crash fingerprinting, retry-read, dedup.
- **Access**: raid auto-lock, owner guard, dashboard auth hardening.
- **Behavior**: presence pulse, UA rotation, quiet hours, typing/read delays.

## Config

New keys live under `protection` in `config.json` (defaults in
`src/utils/configNormalize.js`):

| Key | Purpose |
|---|---|
| `logFilter` | drop fca `refreshFb_dtsg` spam from console/streams |
| `instanceLock` | one process per session (`data/bot.lock`) |
| `sessionGuard` | periodic cookie save, renewal interval, corruption guard |
| `sessionHold` | checkpoint hold escalation (30m → 72h) |
| `watchdog` | memory / event-loop / listener / E2EE recovery |
| `autoLock` | raid guard (commands per window, lock duration) |
| `presence` | optional online/offline pulse |
| `userAgentRotation` | UA rotation for protection traffic |
| `sleepHours` | quiet hours (also fed by legacy `stealth`) |
| `e2ee` | E2EE transport on/off |

Legacy keys (`stealth`, `rateLimit`, `keepAlive`, `mqttHealthCheck`) still work.
Precedence: `protection.<key>` > legacy key > default.

## Environment variables

| Variable | Effect |
|---|---|
| `DASHBOARD_PASSWORD` | overrides `dashboard.password` |
| `ZAO_ALLOW_MULTI_INSTANCE=1` | disables the instance lock (do not use in production) |
| `ZAO_MAX_RSS_MB`, `ZAO_MAX_HEAP_MB` | watchdog memory limits |
| `ZAO_DEBUG_STACKS=1` | include redacted stacks in `safeError` |
| `FB_APPSTATE`, `FB_ALT_STATE` | only fingerprinted, never stored |

## State and privacy

Runtime state lives in `data/` and `.nexca/` (E2EE device store). Both are
git-ignored, together with `account.txt`, `appstate*.json`, `alt.json`, `*.bak`
and `*.log`.

**Railway**: mount a persistent volume for `data/` and `.nexca/`, otherwise
the E2EE device identity and the session hold are lost on every redeploy.

## Verification

```bash
npm test          # node --test
node --check <file>
```
