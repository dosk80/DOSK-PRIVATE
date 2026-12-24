const fs = require('fs');
const path = require('path');

function defaultLog(level, message) {
  try {
    const logger = global.log;
    if (logger && typeof logger[level] === 'function') logger[level](message);
    else if (level === 'warn' || level === 'error') console[level](message);
  } catch (_) { /* logging must never throw */ }
}

/**
 * ZAO-ENGINE Log Filter
 *
 * Cleans the endless `refreshFb_dtsg` error spam that fca-unofficial prints
 * when a (fresh/limited) Facebook session can't fetch fb_dtsg from
 * facebook.com HTML. The error is non-fatal noise - main MQTT keeps working -
 * but every failure dumps ~9 lines of stack trace into the console/log file.
 *
 * Two modes:
 *
 * 1. Live mode  - `install(settings)` wraps console.log/console.error so the
 *    spam is dropped BEFORE it reaches the console or any redirected log
 *    file. Wired at the top of Main.js constructor.
 *
 * 2. CLI mode   - `node ZAO-ENGINE/log_filter.js <logfile> [output]`
 *    Cleans an existing log file (default output: <name>.clean.txt,
 *    pass `-w` / `--overwrite` to replace the original) and prints stats.
 *
 * Configuration (settings.json):
 *   "logFilter": {
 *     "enabled": true,
 *     "patterns": ["<extra regex source strings to drop>"]
 *   }
 */

// Lines that are always dropped (regex sources, matched against the raw line)
const DEFAULT_PATTERNS = [
  'ERR! refreshFb_dtsg',
  'Could not find fb_dtsg in HTML',
  // interleaved write fragments from the same error (e.g. "romise.js:510:31)")
  '[\\w.]*romise\\.js:\\d+:\\d+\\)',
  'bluebird\\\\js\\\\main\\\\async\\.js:\\d+:\\d+\\)',
  'fca-unofficial\\\\src\\\\actions\\\\refreshFb_dtsg\\.js:\\d+:\\d+\\)'
];

// Stack-frame shapes dropped while a known-spam error is "open"
const STACK_FRAME_RE = /^\s*at\s+/;
const SPAM_STACK_RE = /bluebird|node:[\\/]internal|fca-unofficial|process\.processImmediate/;
const FRAGMENT_RE = /^[A-Za-z_][\w.]*\.js:\d+:\d+\)?$/;

class LogFilter {
  constructor(options = {}) {
    const extra = (options.patterns || []).map(p => {
      try { return new RegExp(p); } catch (_) { return null; }
    }).filter(Boolean);

    this.directPatterns = [
      ...DEFAULT_PATTERNS.map(p => { try { return new RegExp(p); } catch (_) { return null; } }),
      ...extra
    ].filter(Boolean);

    this.spamStackOpen = false; // stack suppression window
    this.dropped = 0;
    this.kept = 0;
  }

  /**
   * Returns true if the line should be KEPT, false if dropped.
   */
  keep(rawLine) {
    const line = String(rawLine);

    for (const re of this.directPatterns) {
      if (re.test(line)) {
        // A spam error header opens a suppression window for its stack frames
        if (/refreshFb_dtsg|fb_dtsg in HTML/.test(line)) this.spamStackOpen = true;
        this.dropped++;
        return false;
      }
    }

    // Suppress stack frames that follow a known-spam error
    if (this.spamStackOpen) {
      if (STACK_FRAME_RE.test(line) && SPAM_STACK_RE.test(line)) {
        this.dropped++;
        return false;
      }
      if (FRAGMENT_RE.test(line) && SPAM_STACK_RE.test(line)) {
        this.dropped++;
        return false;
      }
      // Any other "real" line closes the window
      this.spamStackOpen = false;
    }

    this.kept++;
    return true;
  }

  filterText(text) {
    const lines = String(text).split(/\r?\n/);
    const kept = [];
    for (const line of lines) {
      // preserve trailing newline structure: empty last element stays
      if (line === '' && kept.length && lines[lines.length - 1] === '') {
        kept.push(line);
        continue;
      }
      if (this.keep(line)) kept.push(line);
    }
    return kept.join('\n');
  }
}

/**
 * Live mode: install console filters so spam never reaches the console
 * or a redirected log file. Idempotent.
 *
 * Three layers:
 *  1. fca-unofficial's npmlog instance - the `ERR! refreshFb_dtsg` spam is
 *     emitted via log.error() which writes to process.stderr directly,
 *     bypassing console.*. We patch the exact npmlog instance the library
 *     resolves to and swallow only that error name.
 *  2. console.log / console.error wrapper (catches @eryxenx's own
 *     console.error and similar).
 *  3. process.stdout / process.stderr line-buffered net - the final
 *     guarantee: ANY spam line reaching the streams ( Railway/WispByte
 *     capture exactly these ) is dropped before it is written.
 */
let installedHandle = null;

function install(settings = {}) {
  const config = { enabled: true, ...(settings.logFilter || {}) };
  if (!config.enabled) return null;
  if (installedHandle) return installedHandle;

  const filter = new LogFilter(config);
  const restores = [patchNpmlog(filter), patchConsole(filter), patchStreams(filter)];

  installedHandle = {
    filter,
    uninstall() {
      for (const restore of restores.reverse()) {
        try { restore(); } catch (_) { /* best effort */ }
      }
      installedHandle = null;
    }
  };
  defaultLog('success', 'AZRIEL log filter active - refreshFb_dtsg spam suppressed (console + streams)');
  return installedHandle;
}

/** Layer 1: patch fca-unofficial's nested npmlog instance */
function patchNpmlog(filter) {
  try {
    let fcaDir;
    try {
      fcaDir = path.dirname(require.resolve('@vangbanlanhat/fca-unofficial/package.json'));
    } catch (_) {
      fcaDir = path.dirname(require.resolve('fca-unofficial/package.json'));
    }
    const npmlogPath = require.resolve('npmlog', { paths: [fcaDir] });
    const npmlog = require(npmlogPath);
    if (npmlog.__zaoPatched) return () => {};
    npmlog.__zaoPatched = true;
    const rawError = npmlog.error.bind(npmlog);
    npmlog.error = function (name, ...args) {
      if (String(name) === 'refreshFb_dtsg') {
        filter.spamStackOpen = true;
        filter.dropped++;
        return npmlog;
      }
      return rawError(name, ...args);
    };
    return () => {
      npmlog.error = rawError;
      delete npmlog.__zaoPatched;
    };
  } catch (_) {
    // npmlog not resolvable - layer 3 (stream net) still covers it
    return () => {};
  }
}

/** Layer 2: wrap console.log / console.error */
function patchConsole(filter) {
  const originalLog = console.log;
  const originalError = console.error;
  const rawLog = originalLog.bind(console);
  const rawError = originalError.bind(console);

  const write = (raw, args) => {
    const first = args[0];
    // Bot's own log lines (from utils.log) always pass through untouched
    if (typeof first === 'string' && /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]/.test(first)) {
      raw(...args);
      return;
    }
    const line = args.map(a => (typeof a === 'string' ? a : String(a))).join(' ');
    if (filter.keep(line)) raw(...args);
  };

  console.log = (...args) => write(rawLog, args);
  console.error = (...args) => write(rawError, args);

  return () => {
    console.log = originalLog;
    console.error = originalError;
  };
}

/** Layer 3: line-buffered net on process.stdout / process.stderr */
function patchStreams(filter) {
  const streamNames = ['stdout', 'stderr'];
  const rawWrites = {};
  const pendingTail = { stdout: '', stderr: '' };

  const flush = () => {
    for (const name of streamNames) {
      if (pendingTail[name] && rawWrites[name]) {
        const tail = pendingTail[name];
        pendingTail[name] = '';
        if (filter.keep(tail)) {
          try { rawWrites[name](tail); } catch (_) { /* exit race */ }
        }
      }
    }
  };
  process.on('exit', flush);

  for (const name of streamNames) {
    const stream = process[name];
    if (stream.__zaoNetInstalled) continue;
    stream.__zaoNetInstalled = true;
    rawWrites[name] = stream.write.bind(stream);

    stream.write = function (chunk, encoding, cb) {
      // Normalize arguments
      if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
      const text = typeof chunk === 'string'
        ? chunk
        : (Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));

      // Multi-line writes are split; the last partial line stays buffered
      const buffer = pendingTail[name] + text;
      const lines = buffer.split('\n');
      pendingTail[name] = lines.pop();

      const keptLines = [];
      for (const line of lines) {
        if (filter.keep(line + '\n')) keptLines.push(line);
      }
      if (keptLines.length > 0) {
        return rawWrites[name](keptLines.join('\n') + '\n', encoding, cb);
      }
      if (typeof cb === 'function') cb();
      return true;
    };
  }

  return () => {
    try { flush(); } catch (_) { /* best effort */ }
    process.removeListener('exit', flush);
    for (const name of streamNames) {
      const stream = process[name];
      if (rawWrites[name]) {
        try { stream.write = rawWrites[name]; } catch (_) { /* best effort */ }
        try { delete stream.__zaoNetInstalled; } catch (_) { /* best effort */ }
      }
    }
  };
}

/** CLI mode: clean a log file. Returns stats. */
function cleanFile(inputPath, outputPath, overwrite = false) {
  const filter = new LogFilter();
  const raw = fs.readFileSync(inputPath, 'utf8');
  const cleaned = filter.filterText(raw);

  const outPath = overwrite
    ? inputPath
    : (outputPath || inputPath.replace(/\.txt$/i, '') + '.clean.txt');
  fs.writeFileSync(outPath, cleaned, 'utf8');

  const totalIn = raw.split(/\r?\n/).length;
  const totalOut = cleaned.split(/\r?\n/).length;
  const pct = totalIn ? Math.round(100 * (totalIn - totalOut) / totalIn) : 0;
  return { inputPath, outPath, totalIn, totalOut, dropped: filter.dropped, pct };
}

module.exports = { LogFilter, install, cleanFile, DEFAULT_PATTERNS };

// ---- CLI entry point ----
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    console.log([
      'ZAO-ENGINE log filter - cleans refreshFb_dtsg spam from bot logs',
      '',
      'Usage:',
      '  node ZAO-ENGINE/log_filter.js <logfile> [output]   clean a log file',
      '  node ZAO-ENGINE/log_filter.js <logfile> -w         overwrite in place',
      '',
      'Live filtering is automatic - Main.js installs it at startup.'
    ].join('\n'));
    process.exit(args.length === 0 ? 1 : 0);
  }

  const overwrite = args.includes('-w') || args.includes('--overwrite');
  const positional = args.filter(a => !a.startsWith('-'));
  const input = positional[0];
  const output = positional[1];

  try {
    const stats = cleanFile(input, output, overwrite);
    console.log(`Input : ${stats.inputPath} (${stats.totalIn} lines)`);
    console.log(`Output: ${stats.outPath} (${stats.totalOut} lines)`);
    console.log(`Dropped: ${stats.dropped} spam lines (${stats.pct}% removed)`);
  } catch (error) {
    console.error('log_filter failed:', error.message);
    process.exit(1);
  }
}
