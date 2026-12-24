# Security Import from Zao 2.5 - Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the Zao 2.5 FCA stack (with E2EE), its standalone security modules and behavior realism into AZRIEL V1, and harden the dashboard, without adopting Zao's command engine or its committed credentials.

**Architecture:** Port ZAO-ENGINE modules into `src/protection/` and `Azriel-fca/` adapted to the target's `global.GoatBot`/`global.config`/`global.log` contracts; rebuild the FCA wrapper on `@vangbanlanhat/fca-unofficial` + `fb-messenger-e2ee`; wire everything from `Azriel.js` in a fixed order (log filter, instance lock, session hold, login, session guard, protections, watchdog, behavior); harden `src/dashboard/server.js`.

**Tech Stack:** Node 22 (CommonJS), `@vangbanlanhat/fca-unofficial`, `fb-messenger-e2ee`, `mqtt`, `ws`, Express 4 + Socket.io (existing dashboard), `node --test` for tests.

**Spec:** `docs/superpowers/specs/2026-12-16-security-import-design.md`

## Global Constraints

- Node `>=22`; CommonJS only; Windows dev + Railway Linux.
- No live Facebook session is used for verification: `node --check`, `npm test`, credential-less dry boot.
- Never commit `account.txt`, `appstate*`, `alt.json`, `data/cookie-overrides.json`, `.nexca/`, `node_modules/`.
- Secrets are never printed in tests or logs; redaction is part of the ported code.
- The reference tree is read-only: `E:\Zao2\Zao2.3.1\Zao2.3.5\Zao2.3.5`.
- Runtime state lives under `data/` and `.nexca/`.

## Review Focus

- A corrupted or partial appstate written by the guard (cookie drop) - the guard must refuse the write, not brick the session.
- `fs.watch(account.txt)` relogin loop when the guard writes the cookie file - writes must suspend the watcher.
- Two processes sharing one MQTT/E2EE session - instance lock must refuse the second.
- Checkpoint/session-expired errors being retried instead of entering a hold - classification must route them to hold, and holds must beat watchdog restarts.
- Dashboard token accepted from a query string or a readable secrets file - auth must be header-only and the file API must refuse sensitive paths.

---

## Phase 0 - Baseline

### Task 0: Repo hygiene and dependencies

**Files:**
- Modify: `package.json`
- Create: `.gitignore`

**Interfaces:**
- Produces: installed `node_modules`, `npm test` script, engine floor `>=22`.

- [ ] Step 1: `git init` in the project root if `.git` is absent.
- [ ] Step 2: Write `.gitignore`:

```gitignore
node_modules/
data/
.nexca/
account.txt
appstate*.json
alt.json
*.bak
*.log
```

- [ ] Step 3: In `package.json`: remove `@anbuinfosec/fca-unofficial`; add `"@vangbanlanhat/fca-unofficial": "^1.4.10"`, `"fb-messenger-e2ee": "^0.1.12"`, `"mqtt": "^3.0.0"`, `"ws": "^8.23.2"`; set `"engines": {"node": ">=22"}`; add `"test": "node --test tests/"`.
- [ ] Step 4: Run `npm install` (fallback if registry is unreachable: copy the four packages from the reference `node_modules`).
- [ ] Step 5: Verify: `npm ls @vangbanlanhat/fca-unofficial fb-messenger-e2ee` lists both.
- [ ] Step 6: Commit: `chore: baseline deps and gitignore`.

---

## Phase 1 - FCA stack

### Task 1: Foundation utilities

**Files:**
- Create: `src/utils/zaoUtils.js`
- Test: `tests/zaoUtils.test.js`

**Interfaces:**
- Produces:
  - `sha256(text: string): string` (hex)
  - `envFingerprint(primary: string, alt: string): string`
  - `atomicWriteJson(file: string, obj: object, opts?: {mode?: number}): void` (tmp + rename, optional `.bak` rotation)
  - `withTimeout(promise: Promise, ms: number, label?: string): Promise`
  - `jitter(baseMs: number, pct?: number): number`
  - `isSleepHour(date: Date, start: number, end: number, timeZone?: string): boolean`

- [ ] Step 1: Write failing tests in `tests/zaoUtils.test.js`:
  - `envFingerprint('a','b')` equals `envFingerprint('a','b')` and differs for `('a','c')`.
  - `atomicWriteJson` leaves no `.tmp` file and produces valid JSON; second write rotates `.bak`.
  - `withTimeout(new Promise(() => {}), 20)` rejects with a timeout error.
  - `isSleepHour(new Date('2026-12-16T02:00:00'), 1, 7)` is true; `...T09:00` is false.
- [ ] Step 2: Run `node --test tests/zaoUtils.test.js` - expect FAIL (module not found).
- [ ] Step 3: Implement `src/utils/zaoUtils.js` (port `ZAO-ENGINE/utils.js` helpers; keep only the listed exports).
- [ ] Step 4: Run the test - expect PASS.
- [ ] Step 5: Commit: `feat(utils): zao utility foundation`.

### Task 2: Appstate validation + instance lock

**Files:**
- Create: `src/protection/security.js`, `src/protection/instanceLock.js`
- Test: `tests/security.test.js`, `tests/instanceLock.test.js`

**Interfaces:**
- Produces:
  - `validateAppState(list: unknown, opts?: {minCookies?: number}): {ok: boolean, reason?: string, cookies?: Array<{key: string, value: string}>}`
  - `cookieKey(cookie: object): string`
  - `hardenFile(file: string, mode?: number): void`
  - `hardenSensitiveFiles(files: string[]): void`
  - `acquire(dir: string, opts?: {allowMultiInstance?: boolean}): {release(): void, file: string}`
  - `readLock(dir: string): object | null`; `isProcessAlive(pid: number): boolean`; `class InstanceLockError extends Error`

- [ ] Step 1: Failing tests:
  - `validateAppState('nope')` → `{ok:false}`; array of 3 cookies → not ok; missing `c_user` or `xs` → not ok; `xs` value `"deleted"` → not ok; 6 valid cookies → ok.
  - `acquire(tmp)` twice: second throws `InstanceLockError`; after `release()`, re-acquire succeeds; a lock file with a dead PID is reclaimed.
- [ ] Step 2: Run both test files - expect FAIL.
- [ ] Step 3: Port `ZAO-ENGINE/security.js` and `instance_lock.js` (Windows: `chmod` is a no-op; stale lock by dead PID or age).
- [ ] Step 4: Run tests - expect PASS.
- [ ] Step 5: Commit: `feat(protection): appstate validation and instance lock`.

### Task 3: Resilience (classification, backoff, redaction)

**Files:**
- Create: `src/protection/resilience.js`
- Test: `tests/resilience.test.js`

**Interfaces:**
- Produces:
  - `classifyFailure(err: unknown): 'session' | 'transient' | 'scraping_warning' | 'unknown' | 'missing_appstate'`
  - `nextBackoff(attempt: number, opts?: {baseMs?: number, maxMs?: number, jitterPct?: number}): number`
  - `redact(text: string): string`
  - `safeError(err: unknown): {message: string, code?: string, stack?: string}`

- [ ] Step 1: Failing tests: checkpoint message → `session`; `ECONNRESET` and HTTP 429 → `transient`; scraping warning text → `scraping_warning`; `redact` removes values of `c_user/xs/datr/fr/sb` and `EAAAA...` tokens; `nextBackoff` is capped and monotonic.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port `ZAO-ENGINE/resilience.js` verbatim logic, adapted exports.
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): resilience and redaction`.

### Task 4: Session guard

**Files:**
- Create: `src/protection/sessionGuard.js`
- Test: `tests/sessionGuard.test.js`

**Interfaces:**
- Consumes: `atomicWriteJson`, `validateAppState`, `hardenFile`.
- Produces: `createSessionGuard(opts): {install(), persist(reason?), renew(), startRenewal(), suspend(), restore(), finalBackup(), stop()}` where `opts = {api, cookieFile, altFile, overrideFile, backupFile, intervalMs?, renewalMinMs?, renewalMaxMs?, suspendWriter?, log?}`.

- [ ] Step 1: Failing tests (temp dirs): persist writes `cookieFile` atomically and mirrors `altFile`/`overrideFile`; a state missing `xs` or with >50% cookie drop is refused; `suspend()` stops writes until `restore()`; `.bak` rotation keeps the previous good state.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port `ZAO-ENGINE/session_guard.js`; replace its file names with the target's (`account.txt` canonical, mirrors under `data/`); call `suspendWriter(true/false)` around writes (wired to `global._selfWrite` in Task 11).
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): guarded session persistence`.

### Task 5: Session hold

**Files:**
- Create: `src/protection/sessionHold.js`
- Test: `tests/sessionHold.test.js`

**Interfaces:**
- Produces: `beginHold(dir, reason, opts?), readHold(dir), clearHold(dir), describeHold(hold), holdDurationMs(attempts), install({dir, onHold, now?})`, `handleAuthFailure(reason)`.

- [ ] Step 1: Failing tests: escalation `30m, 2h, 6h, 24h, 48h, 72h`; duplicate checkpoint within 30 s is debounced; hold JSON contains no cookie/token strings; `clearHold` removes it; a recent-hold escalation resets after the window.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port `ZAO-ENGINE/session_hold.js` (keep the secret-free hold file).
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): session hold state machine`.

### Task 6: Crash fingerprinting, dedup, retry-read, auto-lock

**Files:**
- Create: `src/protection/crashFingerprinter.js`, `src/protection/dedup.js`, `src/protection/retryRead.js`, `src/protection/autoLockGuard.js`
- Test: `tests/crashFingerprinter.test.js`, `tests/dedup.test.js`, `tests/autoLockGuard.test.js`

**Interfaces:**
- Produces:
  - `recordCrash(dir, err, opts?): {fingerprint: string, count: number}`; `getReport(dir)`; `clearAll(dir)`
  - `createDedup(opts?: {ttlMs?: number, max?: number}): {seen(id: string): boolean, sweep(now?): void}`
  - `retryRead(fn: Function, opts?: {retries?: number, baseMs?: number}): Promise`
  - `createAutoLockGuard(opts): {record(sender: string): void, setLock(ms: number): void, status(): object, stop(): void}`

- [ ] Step 1: Failing tests: same error normalizes to one fingerprint and count increments; dedup `seen('x')` true then false after TTL; `retryRead` retries once then succeeds; auto-lock triggers after 15 records in 30 s and unlocks after the duration (fake timers/now injection).
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port the four modules (`crash_fingerprinter.js`, `dedup.js`, `retry_read.js`, `auto_lock_guard.js`), with `now`/notify callbacks injected.
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): crash fingerprint, dedup, retry, auto-lock`.

### Task 7: Watchdog

**Files:**
- Create: `src/protection/watchdog.js`
- Test: `tests/watchdog.test.js`

**Interfaces:**
- Produces: `decide(state, config): {action: 'none'|'gc'|'warn'|'reconnect_e2ee'|'restart'|'exit', reason: string}`, `install({getState, actions, config}): {stop(), signal(name, value)}`, `DEFAULT_CONFIG`, `configFromSettings(protection)`.

- [ ] Step 1: Failing tests (table-driven): RSS over limit 3x → `restart`; single breach → `gc`; event-loop p99 over limit 3x → `restart`; dead listener → `reconnect_e2ee`; >4 restarts/hour → `exit`; unhandled rejection storm → `restart`.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port `ZAO-ENGINE/watchdog.js` (`perf_hooks.monitorEventLoopDelay`); actions are injected callbacks so tests stay pure.
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): in-process watchdog`.

### Task 8: Log filter + owner guard

**Files:**
- Create: `src/protection/logFilter.js`, `src/protection/ownerGuard.js`
- Test: `tests/logFilter.test.js`

**Interfaces:**
- Produces: `install({patterns?: RegExp[], streams?}): {uninstall()}`; `ensureOwnerAdmin(api, threadID, ownerID): Promise<boolean>`.

- [ ] Step 1: Failing tests: a line matching a pattern is dropped from a fake writable stream while a normal line passes; `uninstall()` restores the original write function.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port `log_filter.js`; implement `ownerGuard` from `owner_guard.js` (promote-only, never demote).
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): log filter and owner guard`.

### Task 9: Behavior realism modules

**Files:**
- Create: `src/protection/naturalPresence.js`, `src/protection/antiDetection.js`, `src/protection/connectionJitter.js`, `src/protection/humanTyping.js`, `src/protection/typingVariator.js`, `src/protection/humanReadReceipt.js`, `src/protection/sessionRefresher.js`
- Test: `tests/behavior.test.js`

**Interfaces:**
- Produces:
  - `startPresencePulse({api, settings, isHeld, now?}): {stop()}`
  - `startUARotation({api, uas, intervalMs?}): {stop()}`; `isSleepHour` re-export
  - `jitteredDelay(attempt, opts?): number`
  - `calcTypingDelay(text: string, opts?: {wpm?: number}): number` (600-9000 ms clamp); `simulateTyping(api, threadID, text): Promise`
  - `createTypingVariator(): {delay(text): number}`
  - `markReadDelayed(api, messageID, delayMs): void`
  - `createSessionRefresher(guard): {start(), stop()}`

- [ ] Step 1: Failing tests: `calcTypingDelay('')` within bounds; long text clamps at 9000; `jitteredDelay` grows with attempts and never exceeds cap; presence pulse does not call the API while `isHeld()` is true (fake timers).
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Extract the behaviors from the reference `main.js`/`handler.js`/`listener.js` into the seven modules (thin, dependency-injected; no module is a no-op).
- [ ] Step 4: Run - expect PASS.
- [ ] Step 5: Commit: `feat(protection): behavior realism modules`.

### Task 10: FCA wrapper on @vangbanlanhat

**Files:**
- Modify: `Azriel-fca/index.js` (rebuild), `Azriel-fca/package.json`
- Create: `Azriel-fca/shim.js`, `Azriel-fca/client.js`, `Azriel-fca/refreshBackoff.js`, `Azriel-fca/threadInfoSync.js`, `Azriel-fca/fastAdd.js`
- Keep: `Azriel-fca/lib/media.js`
- Test: `tests/fcaLayers.test.js`

**Interfaces:**
- Consumes: `@vangbanlanhat/fca-unofficial`.
- Produces:
  - `login(credentials: object, options: object, callback: Function): void` (5 cookie formats preserved)
  - `createShim(api, {httpGet, httpPost}): {ctx, defaultFuncs}`
  - `createClient(api): {messages, threads, users, account, realtime, http, scheduler}`
  - `installRefreshBackoff(api, opts?): {stop()}`
  - `invalidateThread(threadID): void`
  - `addUserFast(api, threadID, userID): Promise<boolean>`

- [ ] Step 1: Failing tests (fake api, no network): `createShim` yields `ctx.jazoest` derived from form data; `installRefreshBackoff` suppresses a second `refreshFb_dtsg` within the window; `createClient` exposes the seven namespaces; cookie normalization accepts all 5 input formats.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Rebuild the wrapper: keep the target's cookie normalization, UA pool, typing helpers, thread cache and `api.azriel` media extensions; port `fca_shim.js`, `fca_client.js`, `refresh_backoff.js`, `thread_info_sync.js`, `fast_add.js`.
- [ ] Step 4: Run - expect PASS; `node --check` every file in `Azriel-fca/`.
- [ ] Step 5: Commit: `feat(fca): migrate to vangbanlanhat stack`.

### Task 11: E2EE adapter

**Files:**
- Create: `Azriel-fca/e2ee.js`
- Test: `tests/e2ee.test.js`

**Interfaces:**
- Consumes: `fb-messenger-e2ee`, `api`.
- Produces: `createE2EE({api, settings, deviceStoreDir, onSessionDead}): {connect(): Promise, listen(cb): Promise, disconnect(): Promise, isConnected(): boolean}`; `resolveDeviceStore(dir, userID): string`; `nextReconnectDelay(attempt): number` (5 s → 5 min cap).

- [ ] Step 1: Failing tests: `resolveDeviceStore(dir, '123')` → `dir/devices/123.json`; `nextReconnectDelay` sequence `5000, 10000, ..., 300000, 300000`; a "session with ... not found" error calls `onSessionDead` instead of reconnecting.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Port `ZAO-ENGINE/fca_e2ee_adapter.js` (serialized, generation-guarded reconnect; delete the device store on HTTP 415).
- [ ] Step 4: Run - expect PASS; `node --check Azriel-fca/e2ee.js`.
- [ ] Step 5: Commit: `feat(fca): E2EE adapter`.

### Task 12: Config normalizer + engine wiring

**Files:**
- Create: `src/utils/configNormalize.js`
- Modify: `Azriel.js`, `src/protection/mqttHealthCheck.js`, `src/protection/keepAlive.js`, `config.json`
- Test: `tests/configNormalize.test.js`

**Interfaces:**
- Consumes: all modules above.
- Produces: `normalizeProtectionConfig(config): object` (new key > legacy key > default); boot order in `Azriel.js`: logFilter → instanceLock → hold check → login (new FCA) → sessionGuard → protections → watchdog → behavior.

- [ ] Step 1: Failing tests: `{protection:{watchdog:{maxRestartsPerHour:2}}, mqttHealthCheck:{checks:3}}` resolves to 2; legacy-only keys map into `protection`; defaults apply when neither exists.
- [ ] Step 2: Run - expect FAIL; implement the normalizer; expect PASS.
- [ ] Step 3: Rewire `Azriel.js`: install log filter first, acquire the instance lock, refuse to start while a hold is active, login through the new wrapper, install the session guard (suspending `global._selfWrite` around writes), start the real protection modules (remove the vaporware list), start the watchdog and behavior modules. `mqttHealthCheck` calls `watchdog.signal('mqtt', ...)` instead of `reLoginBot`; `keepAlive` stays ping-only.
- [ ] Step 4: Replace the fake `protection: 20` dashboard value with the real module count.
- [ ] Step 5: `node --check Azriel.js`; dry boot with no `account.txt`: dashboard starts, no unhandled rejection crash.
- [ ] Step 6: Commit: `feat(engine): wire security stack`.

---

## Phase 2 - Dashboard hardening

### Task 13: Dashboard auth and secret hygiene

**Files:**
- Create: `src/dashboard/auth.js`
- Modify: `src/dashboard/server.js`
- Test: `tests/dashboardAuth.test.js`

**Interfaces:**
- Produces:
  - `createLoginLimiter({max = 5, windowMs = 900000}): {check(ip): {allowed: boolean, retryAfterMs?: number}, fail(ip): void, success(ip): void}`
  - `safeEqual(a: string, b: string): boolean` (timing-safe)
  - `redactConfig(cfg: object): object` (removes `dashboard.password`, `facebookAccount.password`)
  - `isAllowedFilePath(rel: string): boolean` (only `.js/.md/.json` under `src/`, `Azriel-fca/`, `docs/`)

- [ ] Step 1: Failing tests: limiter blocks the 6th attempt and resets after success; `redactConfig` removes both passwords; `isAllowedFilePath('account.txt')`, `('config.json')`, `('.env')`, `('.nexca/devices/1.json')` are false and `('src/engine/core.js')` is true.
- [ ] Step 2: Run - expect FAIL.
- [ ] Step 3: Implement `auth.js`; wire it into `server.js`: rate-limited login, constant-time compare, tokens only from headers (never `?token=`), file API uses `isAllowedFilePath`, `/api/config` uses `redactConfig`, CORS restricted to same origin, basic security headers, `DASHBOARD_PASSWORD` env override.
- [ ] Step 4: Run - expect PASS; `node --check src/dashboard/server.js`.
- [ ] Step 5: Commit: `fix(dashboard): auth, redaction and file API hardening`.

---

## Phase 3 - Verification

### Task 14: Full verification

**Files:**
- Modify: `README.md` (new config keys, env vars, volume note)
- Test: whole suite

- [ ] Step 1: `node --check` every `.js` outside `node_modules` - expect no syntax errors.
- [ ] Step 2: `npm test` - expect all suites PASS.
- [ ] Step 3: Dry boot `node Azriel.js` without `account.txt` - dashboard responds on `/health`, no unhandled rejection.
- [ ] Step 4: Grep the tree for secrets (`EAAAA`, `c_user=`, `xs=`) outside `node_modules`/`data`/`.nexca` - expect none committed.
- [ ] Step 5: Commit: `docs: verification notes for security import`.
