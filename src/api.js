// Panel JSON API.

import {
  clearLoginFailures,
  createSession,
  clearCookieHeader,
  isInitialized,
  loginBlocked,
  recordLoginFailure,
  sessionCookieHeader,
  setAdminPassword,
  verifyPassword,
  verifySession,
} from "./auth.js";
import {
  cacheUser,
  dropUser,
  getSettings,
  getUser,
  invalidateSettings,
  newUserRow,
  normalizeWsPath,
  parseCleanIps,
  serializeUser,
  setSetting,
  userStatus,
  liveUsed,
  dailyUsed,
  dailyLimitBytes,
  parseDailyLimitGb,
} from "./store.js";
import { buildEndpoints, buildClash, buildSingBox, buildVlessLink } from "./links.js";
import { flagPrefixFor, normalizeFlagMode, requestGeo, countryNameFa, coloFlag } from "./geo.js";
import { scanCleanIps } from "./cleanip.js";
import { onlineCount } from "./vless.js";

const VERSION = "1.0.0";
const GB = 1073741824;

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function fail(message, status = 400, code = undefined) {
  return json({ error: message, code }, status);
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return null;
  }
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
}

// Coarse per-IP limiter for the JSON API: stops request floods (and keeps a
// single misbehaving client from burning the daily request quota).
const API_WINDOW_MS = 60000;
const API_MAX_PER_IP = 300;
const apiWindows = new Map();
function apiRateOk(ip) {
  const now = Date.now();
  let win = apiWindows.get(ip);
  if (!win || now >= win.resetAt) {
    win = { count: 0, resetAt: now + API_WINDOW_MS };
    apiWindows.set(ip, win);
    if (apiWindows.size > 5000) {
      for (const [k, w] of apiWindows) if (now >= w.resetAt) apiWindows.delete(k);
    }
  }
  win.count++;
  return win.count <= API_MAX_PER_IP;
}

function settingsPayload(settings) {
  return {
    ws_path: normalizeWsPath(settings.ws_path),
    clean_ips: settings.clean_ips || "",
    daily_limit_gb: Number(settings.daily_limit_gb) || 0,
    daily_used: dailyUsed(),
    daily_limit_bytes: dailyLimitBytes(settings),
    auto_clean_ips: settings.auto_clean_ips === "0" ? 0 : 1,
    clean_ips_scanned_at: Number(settings.clean_ips_scanned_at) || 0,
    flag_mode: normalizeFlagMode(settings.flag_mode) || "auto",
    gaming_mode: settings.gaming_mode === "1" ? 1 : 0,
  };
}

/** Cloudflare edge (colo) info for the current admin request. */
function edgePayload(request) {
  const g = requestGeo(request);
  return {
    colo: g.colo,
    country: g.country,
    edge_country: g.edge_country,
    edge_flag: g.edge_flag,
    edge_name: g.edge_country ? countryNameFa(g.edge_country) : "",
  };
}

function parseBaseHost(base, fallbackHost) {
  if (!base) return fallbackHost;
  try {
    const u = new URL(base);
    return u.host;
  } catch {
    return String(base).replace(/^https?:\/\//, "").split("/")[0] || fallbackHost;
  }
}

function parseOrigin(base, fallbackOrigin) {
  if (!base) return fallbackOrigin;
  try {
    return new URL(base).origin;
  } catch {
    return fallbackOrigin;
  }
}

// ── Input validation ─────────────────────────────────────────────────────────
function cleanName(v) {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (s.length < 1 || s.length > 40) return null;
  return s;
}

function cleanNote(v) {
  if (v == null) return "";
  return String(v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
}

function cleanNumber(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/** Returns { fields } or { error } */
function validateUserInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = cleanName(body.name);
    if (!name) return { error: "نام کاربر باید بین ۱ تا ۴۰ کاراکتر باشد" };
    out.name = name;
  }
  if (!partial || body.data_limit_gb !== undefined) {
    const gb = body.data_limit_gb === undefined || body.data_limit_gb === "" ? 0 : cleanNumber(body.data_limit_gb, 0, 1000000);
    if (gb === null) return { error: "حجم نامعتبر است" };
    out.data_limit = Math.round(gb * GB);
  }
  const daysRaw = body.days !== undefined ? body.days : body.duration_days;
  if (!partial || daysRaw !== undefined) {
    const days = daysRaw === undefined || daysRaw === "" ? 0 : cleanNumber(daysRaw, 0, 3650);
    if (days === null || !Number.isInteger(days)) return { error: "مدت زمان نامعتبر است" };
    out.duration_days = days;
  }
  if (!partial || body.max_conns !== undefined) {
    const mc = body.max_conns === undefined || body.max_conns === "" ? 0 : cleanNumber(body.max_conns, 0, 1000);
    if (mc === null || !Number.isInteger(mc)) return { error: "حداکثر اتصال نامعتبر است" };
    out.max_conns = mc;
  }
  if (!partial || body.start_on_first !== undefined) {
    out.start_on_first = body.start_on_first ? 1 : 0;
  }
  if (!partial || body.note !== undefined) {
    out.note = cleanNote(body.note);
  }
  if (partial && body.enabled !== undefined) {
    out.enabled = body.enabled ? 1 : 0;
  }
  return { fields: out };
}

// ── Main API dispatcher ──────────────────────────────────────────────────────
export async function handleApi(request, env, ctx, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  if (!apiRateOk(clientIp(request))) {
    return fail("درخواست‌های بیش از حد؛ چند لحظه صبر کنید", 429, "rate_limited");
  }

  // ── Public endpoints ───────────────────────────────────────────────────────
  if (path === "/api/setup" && method === "GET") {
    return json({ initialized: await isInitialized(env), version: VERSION });
  }

  // Combined boot check (always 200, avoids noisy 401s in the browser console).
  if (path === "/api/session" && method === "GET") {
    const initialized = await isInitialized(env);
    return json({ initialized, authed: initialized ? await verifySession(env, request) : false, version: VERSION });
  }

  if (path === "/api/setup" && method === "POST") {
    if (await isInitialized(env)) return fail("پنل قبلاً راه‌اندازی شده است", 409);
    const body = await readJson(request);
    if (!body) return fail("درخواست نامعتبر");
    const password = String(body.password || "");
    if (password.length < 8 || password.length > 128) return fail("رمز عبور باید حداقل ۸ کاراکتر باشد");
    await setAdminPassword(env, password);
    const session = await createSession(env);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookieHeader(session.token, session.maxAge) });
  }

  if (path === "/api/login" && method === "POST") {
    if (!(await isInitialized(env))) return fail("پنل هنوز راه‌اندازی نشده است", 400, "not_initialized");
    const ip = clientIp(request);
    if (loginBlocked(ip)) return fail("تلاش‌های ناموفق زیاد بود؛ کمی بعد دوباره امتحان کنید", 429);
    const body = await readJson(request);
    if (!body) return fail("درخواست نامعتبر");
    const ok = await verifyPassword(env, body.password);
    if (!ok) {
      recordLoginFailure(ip);
      return fail("رمز عبور اشتباه است", 401);
    }
    clearLoginFailures(ip);
    const session = await createSession(env);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookieHeader(session.token, session.maxAge) });
  }

  const publicStatus = path.match(/^\/api\/public\/status\/([a-f0-9]{16,64})$/);
  if (publicStatus && method === "GET") {
    const row = await env.DB.prepare("SELECT * FROM users WHERE sub_token = ?").bind(publicStatus[1]).first();
    if (!row) return fail("کاربر پیدا نشد", 404);
    const now = Date.now();
    return json({
      name: row.name,
      status: userStatus(row, now),
      used_bytes: liveUsed(row),
      data_limit: row.data_limit,
      expires_at: row.duration_days > 0 ? (row.start_on_first ? (row.first_used ? row.first_used + row.duration_days * 86400000 : null) : row.created_at + row.duration_days * 86400000) : null,
      duration_days: row.duration_days,
      start_on_first: !!row.start_on_first,
      first_used: row.first_used,
      created_at: row.created_at,
      last_colo: row.last_colo || "",
      last_country: row.last_country || "",
      last_seen: Number(row.last_seen) || 0,
      last_flag: row.last_colo ? coloFlag(row.last_colo) : "",
    });
  }

  // ── Authenticated endpoints ────────────────────────────────────────────────
  if (!path.startsWith("/api/")) return null;

  if (path === "/api/logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": clearCookieHeader() });
  }

  const authed = await verifySession(env, request);
  if (!authed) return fail("ابتدا وارد شوید", 401, "unauthorized");
  if (method !== "GET" && request.headers.get("x-romak") !== "1") {
    return fail("درخواست نامعتبر", 403, "bad_origin");
  }

  if (path === "/api/me" && method === "GET") return json({ ok: true, version: VERSION });

  if (path === "/api/overview" && method === "GET") {
    const settings = await getSettings(env);
    if (url.host && settings.worker_host !== url.host) {
      try {
        await setSetting(env, "worker_host", url.host);
      } catch {}
    }
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled, COALESCE(SUM(used_bytes), 0) AS used, COALESCE(SUM(data_limit), 0) AS total_limit FROM users"
    ).first();
    return json({
      version: VERSION,
      stats: {
        users: row?.total || 0,
        enabled: row?.enabled || 0,
        used_bytes: row?.used || 0,
        total_limit: row?.total_limit || 0,
        online: onlineCount(),
      },
      settings: settingsPayload(settings),
      host: url.host,
      edge: edgePayload(request),
    });
  }

  // ── Users ──────────────────────────────────────────────────────────────────
  if (path === "/api/users" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT * FROM users ORDER BY created_at DESC LIMIT 2000").all();
    const now = Date.now();
    return json({ users: (results || []).map((u) => serializeUser(u, now)) });
  }

  if (path === "/api/users" && method === "POST") {
    const body = await readJson(request);
    if (!body) return fail("درخواست نامعتبر");
    const v = validateUserInput(body);
    if (v.error) return fail(v.error);
    const row = newUserRow({ ...v.fields });
    await env.DB.prepare(
      "INSERT INTO users (id, name, enabled, created_at, duration_days, start_on_first, first_used, data_limit, used_bytes, max_conns, note, sub_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(row.id, row.name, row.enabled, row.created_at, row.duration_days, row.start_on_first, row.first_used, row.data_limit, row.used_bytes, row.max_conns, row.note, row.sub_token)
      .run();
    cacheUser(row);
    return json({ user: serializeUser(row) }, 201);
  }

  const userMatch = path.match(/^\/api\/users\/([0-9a-f-]{36})(?:\/(reset|rotate|links))?$/);
  if (userMatch) {
    const id = userMatch[1];
    const action = userMatch[2];
    const user = await getUser(env, id, true);
    if (!user) return fail("کاربر پیدا نشد", 404);

    if (!action && method === "PATCH") {
      const body = await readJson(request);
      if (!body) return fail("درخواست نامعتبر");
      const v = validateUserInput(body, { partial: true });
      if (v.error) return fail(v.error);
      const keys = Object.keys(v.fields);
      if (!keys.length) return json({ user: serializeUser(user) });
      const sets = keys.map((k) => `${k} = ?`).join(", ");
      const values = keys.map((k) => v.fields[k]);
      await env.DB.prepare(`UPDATE users SET ${sets} WHERE id = ?`).bind(...values, id).run();
      const updated = { ...user, ...v.fields };
      cacheUser(updated);
      return json({ user: serializeUser(updated) });
    }

    if (!action && method === "DELETE") {
      await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
      dropUser(id);
      return json({ ok: true });
    }

    if (action === "reset" && method === "POST") {
      await env.DB.prepare("UPDATE users SET used_bytes = 0 WHERE id = ?").bind(id).run();
      const updated = { ...user, used_bytes: 0 };
      cacheUser(updated);
      return json({ user: serializeUser(updated) });
    }

    if (action === "rotate" && method === "POST") {
      const newId = crypto.randomUUID();
      const newToken = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare("UPDATE users SET id = ?, sub_token = ? WHERE id = ?").bind(newId, newToken, id).run();
      dropUser(id);
      const updated = { ...user, id: newId, sub_token: newToken };
      cacheUser(updated);
      return json({ user: serializeUser(updated) });
    }

    if (action === "links" && method === "GET") {
      const settings = await getSettings(env);
      const wsPath = normalizeWsPath(settings.ws_path);
      const cleanIps = parseCleanIps(settings.clean_ips);
      const fallbackOrigin = new URL(request.url).origin;
      const host = parseBaseHost(url.searchParams.get("base"), url.host);
      const origin = parseOrigin(url.searchParams.get("base"), fallbackOrigin);
      const flag = flagPrefixFor(request, settings);
      const endpointList = buildEndpoints(user, host, cleanIps, { flag });
      const endpoints = endpointList.map((ep) => ({
        key: ep.key,
        label: ep.label,
        name: ep.name,
        address: ep.address,
        uri: buildVlessLink(user, ep, wsPath),
      }));
      const gQuery = url.searchParams.get("gaming");
      const gaming = gQuery == null ? settings.gaming_mode === "1" : /^(1|true|on|yes)$/i.test(gQuery);
      const subBase = `${origin}/sub/${user.sub_token}`;
      return json({
        host,
        origin,
        wsPath,
        flag,
        gaming,
        endpoints,
        subUrl: subBase,
        subUrls: {
          vless: subBase,
          clash: `${subBase}?format=clash`,
          singbox: `${subBase}?format=singbox`,
          gaming: `${subBase}?gaming=1`,
        },
        clash: buildClash(user, endpointList, wsPath, { gaming }),
        singbox: buildSingBox(user, endpointList, wsPath, { gaming }),
      });
    }
    return fail("مسیر پیدا نشد", 404);
  }

  // ── Settings ───────────────────────────────────────────────────────────────
  // ── Automatic clean-IP scan ────────────────────────────────────────────────
  if (path === "/api/clean-ips/scan" && method === "POST") {
    // Remember our own hostname so the cron job can resolve the exact edges
    // serving this worker as well.
    if (url.host && request.headers.get("host") !== undefined) {
      try {
        const cur = await getSettings(env);
        if (cur.worker_host !== url.host) await setSetting(env, "worker_host", url.host);
      } catch {}
    }
    let out;
    try {
      out = await scanCleanIps({ keep: 6, host: url.host });
    } catch {
      out = { ips: [], found: 0, tried: 0, total: 0, ranges: 0 };
    }
    if (!out.ips.length) return fail("آی‌پی سالمی پیدا نشد؛ کمی بعد دوباره تلاش کنید", 502, "scan_failed");
    const now = Date.now();
    await setSetting(env, "clean_ips", out.ips.map((x) => x.ip).join("\n"));
    await setSetting(env, "clean_ips_scanned_at", String(now));
    invalidateSettings();
    const settings = await getSettings(env, true);
    return json({
      ...settingsPayload(settings),
      scan: { found: out.found, tried: out.tried, total: out.total, ranges: out.ranges, results: out.ips },
    });
  }

  if (path === "/api/settings" && method === "GET") {
    const settings = await getSettings(env);
    return json(settingsPayload(settings));
  }

  if (path === "/api/settings" && method === "POST") {
    const body = await readJson(request);
    if (!body) return fail("درخواست نامعتبر");
    if (body.ws_path !== undefined) {
      const raw = String(body.ws_path || "").trim();
      const wsPath = normalizeWsPath(raw);
      if (raw && wsPath !== raw.replace(/\/+$/, "") && wsPath !== raw) {
        // normalize silently, but reject clearly invalid values
        if (!/^\/[A-Za-z0-9/_.-]+$/.test(raw)) return fail("مسیر WebSocket نامعتبر است");
      }
      await setSetting(env, "ws_path", wsPath);
    }
    if (body.clean_ips !== undefined) {
      const ips = parseCleanIps(body.clean_ips);
      await setSetting(env, "clean_ips", ips.join("\n"));
    }
    if (body.daily_limit_gb !== undefined) {
      const gb = parseDailyLimitGb(body.daily_limit_gb);
      if (gb === null) return fail("سقف ترافیک روزانه نامعتبر است");
      await setSetting(env, "daily_limit_gb", String(gb));
    }
    if (body.auto_clean_ips !== undefined) {
      await setSetting(env, "auto_clean_ips", body.auto_clean_ips ? "1" : "0");
    }
    if (body.flag_mode !== undefined) {
      const mode = normalizeFlagMode(body.flag_mode);
      if (mode === null) return fail("کشور یا حالت پرچم نامعتبر است");
      await setSetting(env, "flag_mode", mode);
    }
    if (body.gaming_mode !== undefined) {
      await setSetting(env, "gaming_mode", body.gaming_mode ? "1" : "0");
    }
    if (body.clean_ips_scanned_at !== undefined) {
      const ts = Number(body.clean_ips_scanned_at);
      if (!Number.isFinite(ts) || ts < 0) return fail("زمان اسکن نامعتبر است");
      await setSetting(env, "clean_ips_scanned_at", String(Math.floor(ts)));
    }
    invalidateSettings();
    const settings = await getSettings(env, true);
    return json(settingsPayload(settings));
  }

  if (path === "/api/password" && method === "POST") {
    const body = await readJson(request);
    if (!body) return fail("درخواست نامعتبر");
    if (!(await verifyPassword(env, body.current))) return fail("رمز فعلی اشتباه است", 401);
    const next = String(body.next || "");
    if (next.length < 8 || next.length > 128) return fail("رمز جدید باید حداقل ۸ کاراکتر باشد");
    await setAdminPassword(env, next);
    return json({ ok: true });
  }

  // ── Backup ─────────────────────────────────────────────────────────────────
  if (path === "/api/export" && method === "GET") {
    const settings = await getSettings(env);
    const { results } = await env.DB.prepare("SELECT * FROM users ORDER BY created_at ASC").all();
    return json({
      version: 1,
      exported_at: new Date().toISOString(),
      settings: {
        ws_path: normalizeWsPath(settings.ws_path),
        clean_ips: settings.clean_ips || "",
        daily_limit_gb: Number(settings.daily_limit_gb) || 0,
        auto_clean_ips: settings.auto_clean_ips === "0" ? 0 : 1,
        clean_ips_scanned_at: Number(settings.clean_ips_scanned_at) || 0,
        flag_mode: normalizeFlagMode(settings.flag_mode) || "auto",
        gaming_mode: settings.gaming_mode === "1" ? 1 : 0,
      },
      users: results || [],
    });
  }

  if (path === "/api/import" && method === "POST") {
    const body = await readJson(request);
    if (!body || !Array.isArray(body.users)) return fail("فایل پشتیبان نامعتبر است");
    if (body.users.length > 2000) return fail("تعداد کاربران بیش از حد مجاز است");
    const rows = [];
    for (const raw of body.users) {
      if (!raw || typeof raw !== "object") continue;
      const id = String(raw.id || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) continue;
      const subToken = String(raw.sub_token || "").replace(/[^a-f0-9]/g, "");
      if (subToken.length < 16) continue;
      rows.push([
        id,
        cleanName(raw.name) || "user",
        raw.enabled ? 1 : 0,
        Number(raw.created_at) || Date.now(),
        Math.max(0, Math.min(3650, parseInt(raw.duration_days, 10) || 0)),
        raw.start_on_first ? 1 : 0,
        Number(raw.first_used) || 0,
        Math.max(0, Number(raw.data_limit) || 0),
        Math.max(0, Number(raw.used_bytes) || 0),
        Math.max(0, Math.min(1000, parseInt(raw.max_conns, 10) || 0)),
        cleanNote(raw.note),
        subToken.slice(0, 32),
        String(raw.last_colo || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4),
        String(raw.last_country || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2),
        Math.max(0, Number(raw.last_seen) || 0),
      ]);
    }
    if (!rows.length) return fail("هیچ کاربر معتبری در فایل نبود");
    const stmts = [env.DB.prepare("DELETE FROM users")];
    for (const r of rows) {
      stmts.push(
        env.DB.prepare(
          "INSERT OR REPLACE INTO users (id, name, enabled, created_at, duration_days, start_on_first, first_used, data_limit, used_bytes, max_conns, note, sub_token, last_colo, last_country, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(...r)
      );
    }
    await env.DB.batch(stmts);
    if (body.settings && typeof body.settings === "object") {
      if (body.settings.ws_path !== undefined) await setSetting(env, "ws_path", normalizeWsPath(body.settings.ws_path));
      if (body.settings.clean_ips !== undefined) await setSetting(env, "clean_ips", parseCleanIps(body.settings.clean_ips).join("\n"));
      if (body.settings.daily_limit_gb !== undefined) {
        const gb = parseDailyLimitGb(body.settings.daily_limit_gb);
        if (gb !== null) await setSetting(env, "daily_limit_gb", String(gb));
      }
      if (body.settings.auto_clean_ips !== undefined) {
        await setSetting(env, "auto_clean_ips", body.settings.auto_clean_ips ? "1" : "0");
      }
      if (body.settings.clean_ips_scanned_at !== undefined) {
        const ts = Number(body.settings.clean_ips_scanned_at);
        if (Number.isFinite(ts) && ts >= 0) await setSetting(env, "clean_ips_scanned_at", String(Math.floor(ts)));
      }
      if (body.settings.flag_mode !== undefined) {
        const mode = normalizeFlagMode(body.settings.flag_mode);
        if (mode !== null) await setSetting(env, "flag_mode", mode);
      }
      if (body.settings.gaming_mode !== undefined) {
        await setSetting(env, "gaming_mode", body.settings.gaming_mode ? "1" : "0");
      }
      invalidateSettings();
    }
    // Invalidate local cache so imported values are used immediately.
    const { results: fresh } = await env.DB.prepare("SELECT * FROM users").all();
    for (const u of fresh || []) cacheUser(u);
    return json({ ok: true, imported: rows.length });
  }

  return fail("مسیر پیدا نشد", 404);
}
