// Data layer: D1 schema bootstrap, in-isolate caches, coalesced traffic accounting.
// Everything on the hot path (VLESS auth) is served from memory; D1 is touched at
// most once per user per cache TTL, and traffic writes are coalesced into a single
// batched UPDATE per burst. This keeps free-tier limits far away and makes
// connections fast.

import { randomHex, pbkdf2Hex, uuidv4 } from "./crypto.js";
import { flagOf, coloFlag, countryOfColo } from "./geo.js";

const DEFAULT_CLEAN_IPS = "104.18.28.7\n104.17.148.22\n172.64.146.211\n188.114.96.1\n104.20.0.1";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    duration_days INTEGER NOT NULL DEFAULT 0,
    start_on_first INTEGER NOT NULL DEFAULT 0,
    first_used INTEGER NOT NULL DEFAULT 0,
    data_limit INTEGER NOT NULL DEFAULT 0,
    used_bytes INTEGER NOT NULL DEFAULT 0,
    max_conns INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    sub_token TEXT NOT NULL DEFAULT '',
    last_colo TEXT NOT NULL DEFAULT '',
    last_country TEXT NOT NULL DEFAULT '',
    last_seen INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_sub_token ON users(sub_token)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];

export class NoDatabaseError extends Error {}

let readyPromise = null;
let readyEnv = null;

/** Ensures schema + default settings exist. Runs once per isolate. */
export function ensureReady(env) {
  if (!env || !env.DB) throw new NoDatabaseError("D1 binding `DB` is not configured");
  if (readyPromise && readyEnv === env) return readyPromise;
  readyEnv = env;
  readyPromise = init(env).catch((err) => {
    readyPromise = null;
    throw err;
  });
  return readyPromise;
}

async function init(env) {
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  const stmts = [
    env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind("installed", "1"),
    env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind("secret", randomHex(32)),
    env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind("ws_path", "/ws"),
    env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind("clean_ips", DEFAULT_CLEAN_IPS),
  ];
  if (env.ADMIN_PASSWORD) {
    const salt = randomHex(16);
    const hash = await pbkdf2Hex(String(env.ADMIN_PASSWORD), salt);
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind("admin_salt", salt),
      env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind("admin_hash", hash)
    );
  }
  await env.DB.batch(stmts);

  // Schema migration for databases created before connection-geography tracking.
  try {
    const mig = await env.DB.prepare("SELECT value FROM settings WHERE key = 'schema_v'").first();
    if (!mig || Number(mig.value) < 2) {
      for (const ddl of [
        "last_colo TEXT NOT NULL DEFAULT ''",
        "last_country TEXT NOT NULL DEFAULT ''",
        "last_seen INTEGER NOT NULL DEFAULT 0",
      ]) {
        try {
          await env.DB.prepare(`ALTER TABLE users ADD COLUMN ${ddl}`).run();
        } catch {
          /* column already exists */
        }
      }
      await env.DB.prepare(
        "INSERT INTO settings (key, value) VALUES ('schema_v', '2') ON CONFLICT(key) DO UPDATE SET value = '2'"
      ).run();
    }
  } catch {
    /* migration is best-effort; fresh databases already have the columns */
  }
}

// ── Settings cache ───────────────────────────────────────────────────────────
const SETTINGS_TTL = 15000;
let settingsCache = { data: null, at: 0 };

// ── Global daily traffic budget ──────────────────────────────────────────────
// A worker-wide safety valve: when total relayed bytes for the current UTC day
// reach `daily_limit_gb`, new connections are refused and active ones are
// closed at the next tick. Keeps runaway usage (and the risk of hitting
// platform limits / abuse flags) under the admin's control. 0 = unlimited.
const GB = 1073741824;
const daily = { day: "", bytes: 0, loaded: false };

function todayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function rollDaily(now = Date.now()) {
  const d = todayKey(now);
  if (daily.day !== d) {
    daily.day = d;
    daily.bytes = 0;
  }
}

function applyDaily(data) {
  if (!daily.loaded) {
    daily.day = data.daily_day || "";
    daily.bytes = Number(data.daily_bytes) || 0;
    daily.loaded = true;
  }
  rollDaily();
  data.daily_day = daily.day;
  data.daily_bytes = String(daily.bytes);
  return data;
}

export function dailyUsed() {
  if (!daily.loaded) return 0;
  rollDaily();
  return daily.bytes;
}

export function dailyLimitBytes(settings) {
  const gb = Number(settings && settings.daily_limit_gb) || 0;
  return gb > 0 ? Math.round(gb * GB) : 0;
}

export function dailyExceeded(settings) {
  const limit = dailyLimitBytes(settings);
  return limit > 0 && dailyUsed() >= limit;
}

export function parseDailyLimitGb(raw) {
  if (raw === "" || raw == null) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  return n;
}

export async function getSettings(env, force = false) {
  const now = Date.now();
  if (!force && settingsCache.data && now - settingsCache.at < SETTINGS_TTL) return applyDaily(settingsCache.data);
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  const data = {};
  for (const row of results || []) data[row.key] = row.value;
  settingsCache = { data: applyDaily(data), at: now };
  return settingsCache.data;
}

export function invalidateSettings() {
  settingsCache = { data: null, at: 0 };
}

export async function setSetting(env, key, value) {
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, String(value))
    .run();
  if (settingsCache.data) settingsCache.data[key] = String(value);
}

export function parseCleanIps(raw) {
  const seen = new Set();
  const out = [];
  for (const line of String(raw || "").split(/[\s,;]+/)) {
    const ip = line.trim();
    if (!ip || seen.has(ip)) continue;
    // basic sanity: IPv4, IPv6, or hostname
    if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip) && !/^[a-zA-Z0-9.-]{3,253}$/.test(ip)) continue;
    seen.add(ip);
    out.push(ip);
  }
  return out.slice(0, 12);
}

export function normalizeWsPath(raw) {
  let p = String(raw || "/ws").trim();
  if (!p.startsWith("/")) p = "/" + p;
  p = p.replace(/\/{2,}/g, "/").replace(/[^A-Za-z0-9/_\-.]/g, "");
  if (p.length < 2) p = "/ws";
  return p.slice(0, 64);
}

// ── User cache ───────────────────────────────────────────────────────────────
const USER_TTL = 20000;
const userCache = new Map(); // id -> { u, at }
const pendingTraffic = new Map(); // id -> unflushed bytes
const pendingFirstUsed = new Set();

export async function getUser(env, id, force = false) {
  const now = Date.now();
  const cached = userCache.get(id);
  if (!force && cached && now - cached.at < USER_TTL) return cached.u;
  let user = null;
  try {
    user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
  } catch {
    return cached ? cached.u : null;
  }
  if (!user) {
    userCache.delete(id);
    return null;
  }
  userCache.set(id, { u: user, at: now });
  if (userCache.size > 4000) {
    // drop the oldest quarter
    const keys = [...userCache.keys()].slice(0, 1000);
    for (const k of keys) userCache.delete(k);
  }
  return user;
}

export function cacheUser(user) {
  if (user) userCache.set(user.id, { u: user, at: Date.now() });
}

export function dropUser(id) {
  userCache.delete(id);
}

// ── Status / quota logic ─────────────────────────────────────────────────────
export function expiryOf(u) {
  if (!u.duration_days || u.duration_days <= 0) return null;
  const base = u.start_on_first ? u.first_used : u.created_at;
  if (!base) return null;
  return base + u.duration_days * 86400000;
}

export function userStatus(u, now = Date.now()) {
  if (!u || !u.enabled) return "disabled";
  if (u.data_limit > 0 && (u.used_bytes || 0) >= u.data_limit) return "quota";
  const exp = expiryOf(u);
  if (exp && now > exp) return "expired";
  return "active";
}

export function liveUsed(u) {
  return (u.used_bytes || 0) + (pendingTraffic.get(u.id) || 0);
}

export function canUse(u, now = Date.now()) {
  if (userStatus(u, now) !== "active") return false;
  if (u.data_limit > 0 && liveUsed(u) >= u.data_limit) return false;
  return true;
}

export function serializeUser(u, now = Date.now()) {
  const exp = expiryOf(u);
  return {
    id: u.id,
    name: u.name,
    enabled: !!u.enabled,
    created_at: u.created_at,
    duration_days: u.duration_days,
    start_on_first: !!u.start_on_first,
    first_used: u.first_used,
    data_limit: u.data_limit,
    used_bytes: liveUsed(u),
    max_conns: u.max_conns,
    note: u.note,
    sub_token: u.sub_token,
    status: userStatus(u, now),
    expires_at: exp,
    last_colo: u.last_colo || "",
    last_country: u.last_country || "",
    last_seen: Number(u.last_seen) || 0,
    last_flag: u.last_colo ? coloFlag(u.last_colo) : "",
    last_edge_country: u.last_colo ? countryOfColo(u.last_colo) : "",
    last_country_flag: u.last_country ? flagOf(u.last_country) : "",
  };
}

export function newUserRow(input, now = Date.now()) {
  return {
    id: uuidv4(),
    name: input.name,
    enabled: 1,
    created_at: now,
    duration_days: input.duration_days,
    start_on_first: input.start_on_first ? 1 : 0,
    first_used: 0,
    data_limit: input.data_limit,
    used_bytes: 0,
    max_conns: input.max_conns,
    note: input.note || "",
    sub_token: randomHex(12),
    last_colo: "",
    last_country: "",
    last_seen: 0,
  };
}

// ── Connection geography (last colo / country per user) ──────────────────────
// Written at most once per minute per user per isolate so a busy connection
// never turns into a stream of D1 writes.
const PRESENCE_INTERVAL = 60000;
const presenceAt = new Map(); // userId -> last write timestamp

export function touchPresence(env, ctx, id, info) {
  if (!id || !env || !env.DB) return;
  const now = Date.now();
  const prev = presenceAt.get(id) || 0;
  if (now - prev < PRESENCE_INTERVAL) return;
  presenceAt.set(id, now);
  const colo = String((info && info.colo) || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  const country = String((info && info.country) || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
  // Never overwrite a known colo/country with blanks (e.g. local dev requests
  // without request.cf); last_seen is always refreshed.
  const sets = ["last_seen = ?"];
  const vals = [now];
  if (colo) {
    sets.push("last_colo = ?");
    vals.push(colo);
  }
  if (country) {
    sets.push("last_country = ?");
    vals.push(country);
  }
  const cached = userCache.get(id);
  if (cached) {
    if (colo) cached.u.last_colo = colo;
    if (country) cached.u.last_country = country;
    cached.u.last_seen = now;
  }
  const p = env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...vals, id)
    .run()
    .catch(() => {
      presenceAt.delete(id);
    });
  try {
    ctx.waitUntil(p);
  } catch {
    p.catch(() => {});
  }
}

// ── Traffic accounting ───────────────────────────────────────────────────────
// Deltas are coalesced in memory and written with ONE batched UPDATE per burst.
// The flush starts synchronously inside the calling event (WebSocket close /
// message / tick), so it runs within a live request context: scheduling D1 I/O
// from a detached timer after the event ended would be dropped by the runtime.
// Concurrent closes during an in-flight flush coalesce into a single follow-up.

let flushRunning = false;
let flushAgain = false;

/** Adds used bytes for a user and kicks off a coalesced D1 flush. */
export function addTraffic(env, ctx, id, bytes) {
  if (!id || !(bytes > 0)) return;
  pendingTraffic.set(id, (pendingTraffic.get(id) || 0) + bytes);
  if (daily.loaded) {
    rollDaily();
    daily.bytes += bytes;
  }
  requestFlush(env, ctx);
}

export function markFirstUsed(env, ctx, id, ts) {
  const cached = userCache.get(id);
  if (cached) cached.u.first_used = ts;
  pendingFirstUsed.add(id);
  requestFlush(env, ctx);
}

function requestFlush(env, ctx) {
  if (flushRunning) {
    flushAgain = true;
    return;
  }
  flushRunning = true;
  const job = (async () => {
    try {
      do {
        flushAgain = false;
        await writePending(env);
      } while (flushAgain && (pendingTraffic.size || pendingFirstUsed.size));
    } finally {
      flushRunning = false;
    }
  })();
  if (ctx && typeof ctx.waitUntil === "function") {
    try {
      ctx.waitUntil(job);
    } catch {
      job.catch(() => {});
    }
  } else {
    job.catch(() => {});
  }
}

async function writePending(env) {
  if (!pendingTraffic.size && !pendingFirstUsed.size) return;
  const traffic = [...pendingTraffic];
  const firstUsed = [...pendingFirstUsed];
  pendingTraffic.clear();
  pendingFirstUsed.clear();
  const now = Date.now();
  const stmts = [];
  for (const [id, bytes] of traffic) {
    stmts.push(env.DB.prepare("UPDATE users SET used_bytes = used_bytes + ? WHERE id = ?").bind(bytes, id));
  }
  for (const id of firstUsed) {
    stmts.push(env.DB.prepare("UPDATE users SET first_used = ? WHERE id = ? AND first_used = 0").bind(now, id));
  }
  if (!stmts.length) return;
  // Persist the worker-wide daily counter in the same batch as the user
  // updates (absolute values keep the write idempotent across retries).
  const wroteDaily = daily.loaded;
  if (wroteDaily) {
    rollDaily();
    stmts.push(
      env.DB.prepare("INSERT INTO settings (key, value) VALUES ('daily_day', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(daily.day),
      env.DB.prepare("INSERT INTO settings (key, value) VALUES ('daily_bytes', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(daily.bytes))
    );
  }
  const trafficTotal = traffic.reduce((sum, [, b]) => sum + b, 0);
  // Reflect the bytes in the in-memory cache immediately (before awaiting D1) so
  // a connection opened while the batch is in flight still sees the live usage.
  for (const [id, bytes] of traffic) {
    const cached = userCache.get(id);
    if (cached) cached.u.used_bytes = (cached.u.used_bytes || 0) + bytes;
  }
  try {
    await env.DB.batch(stmts);
    if (wroteDaily && settingsCache.data) {
      settingsCache.data.daily_day = daily.day;
      settingsCache.data.daily_bytes = String(daily.bytes);
    }
  } catch {
    // Roll the estimate back and put the deltas back so they retry on the next event.
    for (const [id, bytes] of traffic) {
      const cached = userCache.get(id);
      if (cached) cached.u.used_bytes = Math.max(0, (cached.u.used_bytes || 0) - bytes);
      pendingTraffic.set(id, (pendingTraffic.get(id) || 0) + bytes);
    }
    for (const id of firstUsed) pendingFirstUsed.add(id);
    if (wroteDaily) daily.bytes = Math.max(0, daily.bytes - trafficTotal);
  }
}

export function pendingBytes() {
  let total = 0;
  for (const bytes of pendingTraffic.values()) total += bytes;
  return total;
}
