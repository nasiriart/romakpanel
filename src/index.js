import { handleVless } from "./vless.js";
import { handleApi, json } from "./api.js";
import {
  NoDatabaseError,
  ensureReady,
  getSettings,
  invalidateSettings,
  liveUsed,
  normalizeWsPath,
  parseCleanIps,
  setSetting,
  userStatus,
  expiryOf,
} from "./store.js";
import { scanCleanIps } from "./cleanip.js";
import { buildEndpoints, buildSubscription, detectFormat, hostFromRequest } from "./links.js";
import { flagPrefixFor } from "./geo.js";
import { renderLanding, renderNotFound, renderDbError, renderError, renderGate, renderStatus } from "./pages.js";
import { verifySession } from "./auth.js";
import PANEL_HTML from "./panel.html";

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
};

function html(body, status = 200, extra = {}) {
  return new Response(body, { status, headers: { ...HTML_HEADERS, ...extra } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const upgrade = (request.headers.get("Upgrade") || "").toLowerCase();
    // Crash shield: nothing should ever reach the runtime as an uncaught
    // exception (which surfaces to visitors as Cloudflare "Error 1101").
    try {
      return await route(request, env, ctx, url, upgrade);
    } catch (err) {
      if (upgrade === "websocket") return new Response("Server error", { status: 503 });
      if (url.pathname.startsWith("/api/")) return json({ error: "خطای داخلی سرور" }, 500);
      return html(renderError(), 500);
    }
  },

  // Cron Trigger (every 3 hours — see [triggers] in wrangler.toml): refresh the
  // clean-IP list even when nobody opens the panel. All failures are swallowed
  // so a scheduled run can never surface an error to visitors.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        try {
          await ensureReady(env);
          const settings = await getSettings(env, true);
          if (settings.auto_clean_ips === "0") return;
          const out = await scanCleanIps({ keep: 6, host: settings.worker_host || "" });
          if (!out.ips.length) return;
          await setSetting(env, "clean_ips", out.ips.map((x) => x.ip).join("\n"));
          await setSetting(env, "clean_ips_scanned_at", String(Date.now()));
          invalidateSettings();
        } catch {
          /* keep the previous list on any failure */
        }
      })()
    );
  },
};

async function route(request, env, ctx, url, upgrade) {
  const path = url.pathname;

  if (path === "/health") return json({ ok: true });
  if (path === "/favicon.ico") return new Response(null, { status: 204 });
  if (path === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" },
    });
  }

  // Make sure schema/settings exist before doing anything that touches D1.
  try {
    await ensureReady(env);
  } catch (err) {
    if (err instanceof NoDatabaseError) {
      if (upgrade === "websocket") return new Response("Not configured", { status: 503 });
      return html(renderDbError(), 500);
    }
    if (upgrade === "websocket") return new Response("Server error", { status: 500 });
    return html(renderError(), 500);
  }

  // ── VLESS-over-WebSocket endpoint ────────────────────────────────────────
  if (upgrade === "websocket") {
    const settings = await getSettings(env);
    const wsPath = normalizeWsPath(settings.ws_path);
    // Some clients (sing-box and anything built on it: Hiddify, NekoBox,
    // Karing, …) take the path from `?ed=2048` links and percent-encode the
    // question mark, sending `GET /ws%3Fed=2048`. Accept that as the plain
    // ws path instead of answering 404.
    let clean = path;
    try {
      clean = decodeURIComponent(path);
    } catch {}
    clean = clean.split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
    if (clean === wsPath) return handleVless(request, env, ctx);
    return new Response("Not Found", { status: 404 });
  }

  // ── API ──────────────────────────────────────────────────────────────────
  if (path.startsWith("/api/")) {
    try {
      const res = await handleApi(request, env, ctx, url);
      return res || json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: "خطای داخلی سرور" }, 500);
    }
  }

  // ── Subscription ─────────────────────────────────────────────────────────
  if (path.startsWith("/sub/")) {
    const token = path.slice(5).replace(/\/+$/, "");
    if (!/^[a-f0-9]{16,64}$/.test(token)) return new Response("Not Found", { status: 404 });
    const user = await env.DB.prepare("SELECT * FROM users WHERE sub_token = ?").bind(token).first();
    if (!user) return new Response("Not Found", { status: 404 });
    const settings = await getSettings(env);
    const wsPath = normalizeWsPath(settings.ws_path);
    const cleanIps = parseCleanIps(settings.clean_ips);
    const host = hostFromRequest(request);
    const endpoints = buildEndpoints(user, host, cleanIps, { flag: flagPrefixFor(request, settings) });
    const format = detectFormat(url, request);
    // Gaming (low-ping) output can be forced per link with ?gaming=1 / ?gaming=0;
    // otherwise the panel-wide setting decides.
    const gParam = url.searchParams.get("gaming");
    const gaming = gParam == null ? settings.gaming_mode === "1" : /^(1|true|on|yes)$/i.test(gParam);
    const { body, contentType } = buildSubscription(user, endpoints, wsPath, format, { gaming });
    const limit = user.data_limit || 0;
    const exp = expiryOf(user);
    const headers = {
      "content-type": contentType,
      "cache-control": "no-store",
      "subscription-userinfo": `upload=0; download=${liveUsed(user)}; total=${limit}; expire=${exp ? Math.floor(exp / 1000) : 0}`,
      "profile-title": "Romak",
      "profile-update-interval": "12",
      "profile-web-page-url": `${url.origin}/status/${token}`,
      "content-disposition": 'attachment; filename="romak.txt"',
    };
    return new Response(body, { status: 200, headers });
  }

  // ── Status page ──────────────────────────────────────────────────────────
  if (path.startsWith("/status/")) {
    const token = path.slice(8).replace(/\/+$/, "");
    if (!/^[a-f0-9]{16,64}$/.test(token)) return html(renderNotFound(), 404);
    const user = await env.DB.prepare("SELECT * FROM users WHERE sub_token = ?").bind(token).first();
    if (!user) return html(renderNotFound(), 404);
    const now = Date.now();
    const view = { ...user, used_bytes: liveUsed(user) };
    return html(
      renderStatus({ user: view, status: userStatus(view, now), subUrl: `${url.origin}/sub/${token}` }),
      200,
      { "cache-control": "no-store" }
    );
  }

  // ── Panel ────────────────────────────────────────────────────────────────
  // The full panel bundle is only served to requests carrying a valid admin
  // session cookie. Everyone else gets a minimal, neutral login/setup screen,
  // so anonymous scanners fetching /panel cannot see the panel source.
  if (path === "/panel" || path === "/panel/") {
    let authed = false;
    try {
      authed = await verifySession(env, request);
    } catch {
      authed = false;
    }
    if (authed) {
      return html(PANEL_HTML, 200, { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
    }
    const settings = await getSettings(env);
    return html(renderGate({ initialized: Boolean(settings.admin_hash) }), 200, {
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    });
  }

  // ── Landing ──────────────────────────────────────────────────────────────
  if (path === "/" && (request.method === "GET" || request.method === "HEAD")) {
    const settings = await getSettings(env);
    return html(
      renderLanding({
        initialized: Boolean(settings.admin_hash),
      }),
      200,
      { "cache-control": "public, max-age=60" }
    );
  }

  return html(renderNotFound(), 404);
}
