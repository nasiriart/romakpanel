// End-to-end test against a local `wrangler dev` server (http://127.0.0.1:8787).
// Usage: node scripts/test-e2e.mjs
import { randomUUID } from "node:crypto";

const BASE = process.env.ROMAK_TEST_BASE || "http://127.0.0.1:8787";
const WS_BASE = BASE.replace(/^http/, "ws");
const PASSWORD = "TestPass-Romak-1"; // fixed so the suite can be re-run against a persistent local DB
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_GLOBAL = "11111111-2222-4333-8444-555555555555";

let passed = 0;
function ok(cond, name, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    console.error(`  ✗ ${name} ${extra}`);
    process.exitCode = 1;
    throw new Error(`assertion failed: ${name}`);
  }
}

async function waitReady() {
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("server did not become ready");
}

let cookie = "";
async function call(path, { method = "GET", body, auth = true, headers = {} } = {}) {
  const h = { ...headers };
  if (auth && cookie) h.cookie = cookie;
  if (body !== undefined) h["content-type"] = "application/json";
  if (method !== "GET" && h["x-romak"] === undefined) h["x-romak"] = "1";
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
  const setCookie = res.headers.getSetCookie?.() || [];
  if (setCookie.length) cookie = setCookie[0].split(";")[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { res, text, json };
}

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, "");
  return Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
}

function vlessHeader(uuid, host, port, cmd = 1) {
  const hostBytes = new TextEncoder().encode(host);
  const out = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 1 + hostBytes.length);
  let i = 0;
  out[i++] = 0;
  out.set(uuidToBytes(uuid), i);
  i += 16;
  out[i++] = 0; // addons length
  out[i++] = cmd;
  out[i++] = (port >> 8) & 0xff;
  out[i++] = port & 0xff;
  out[i++] = 2; // domain
  out[i++] = hostBytes.length;
  out.set(hostBytes, i);
  return out;
}

function runVless(uuid, host, port, payload, { timeout = 20000, cmd = 1 } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WS_BASE}/ws?ed=2048`);
    ws.binaryType = "arraybuffer";
    const chunks = [];
    let done = false;
    const finish = (reason) => {
      if (done) return;
      done = true;
      try {
        ws.close();
      } catch {}
      resolve({ reason, data: Buffer.concat(chunks) });
    };
    ws.onopen = () => {
      const h = vlessHeader(uuid, host, port, cmd);
      const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
      const merged = new Uint8Array(h.length + body.length);
      merged.set(h, 0);
      merged.set(body, h.length);
      ws.send(merged);
    };
    ws.onmessage = (ev) => chunks.push(Buffer.from(ev.data));
    ws.onclose = (ev) => finish(`close:${ev.code}`);
    ws.onerror = () => finish("error");
    setTimeout(() => finish("timeout"), timeout);
  });
}

function dnsQuery(name, type = 1) {
  const labels = name.split(".").map((l) => new TextEncoder().encode(l));
  const parts = [];
  const id = [0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
  parts.push(Buffer.from(id));
  for (const l of labels) parts.push(Buffer.from([l.length]), Buffer.from(l));
  parts.push(Buffer.from([0, 0, type, 0, 1]));
  return Buffer.concat(parts);
}

async function main() {
  await waitReady();
  console.log("— HTTP & panel API —");
  {
    const r = await call("/", { auth: false });
    ok(r.res.status === 200 && r.text.includes("Romak"), "landing page renders");
    ok(r.res.headers.get("content-security-policy")?.includes("default-src 'self'"), "CSP header present");
    ok(!/پروکسی|VLESS|vless|Clash|Sing-box|WebSocket|آی‌پی تمیز|workers?\.dev/i.test(r.text), "landing page exposes no proxy fingerprints");
    ok(!/(^|[^a-z])\/ws([^a-z]|$)/i.test(r.text.replace(/<\/?[a-z][^>]*>/g, " ").replace(/\s+/g, " ")), "landing page does not leak the WS path");
    ok(r.res.headers.get("x-robots-tag")?.includes("noindex"), "landing page sends noindex header");
  }
  {
    const r = await call("/health", { auth: false });
    ok(r.res.status === 200 && r.json && r.json.ok === true && Object.keys(r.json).length === 1, "health endpoint returns a minimal body");
  }
  {
    const r = await call("/robots.txt", { auth: false });
    ok(r.res.status === 200 && /User-agent:\s*\*/i.test(r.text) && /Disallow:\s*\/\s*$/im.test(r.text), "robots.txt disallows crawling");
  }
  {
    const r = await call("/panel", { auth: false });
    ok(
      r.res.status === 200 &&
        (r.text.includes('id="login-form"') || r.text.includes('id="setup-form"')) &&
        !r.text.includes("__romakQR") &&
        !/پروکسی|VLESS|vless|Clash|Sing-box|WebSocket|آی‌پی تمیز|workers?\.dev/i.test(r.text) &&
        r.res.headers.get("x-robots-tag")?.includes("noindex"),
      "unauthenticated /panel serves only a neutral login gate",
      r.text.slice(0, 300)
    );
  }
  {
    const r = await call("/api/overview");
    ok(r.res.status === 401, "overview requires auth");
  }
  {
    const r = await call("/api/setup", { method: "POST", body: { password: PASSWORD }, auth: false });
    if (r.res.status === 409) {
      // DB was already initialized by a previous run of this suite.
      const l = await call("/api/login", { method: "POST", body: { password: "TestPass-Romak-1" }, auth: false });
      ok(l.res.status === 200 && cookie.startsWith("romak_session="), "existing panel login + session cookie", l.text);
    } else {
      ok(r.res.status === 200 && r.json?.ok, "setup creates panel + session", r.text);
      ok(cookie.startsWith("romak_session="), "session cookie set");
    }
  }
  {
    const r = await call("/api/setup", { method: "POST", body: { password: "another-pass" }, auth: false });
    ok(r.res.status === 409, "second setup is rejected");
  }
  {
    const r = await call("/api/login", { method: "POST", body: { password: "wrong-password" }, auth: false });
    ok(r.res.status === 401, "wrong password rejected");
  }
  {
    const r = await call("/api/login", { method: "POST", body: { password: PASSWORD }, auth: false });
    ok(r.res.status === 200, "login works");
  }
  {
    const r = await call("/panel");
    ok(
      r.res.status === 200 &&
        r.text.includes("window.__romakQR") &&
        !r.text.includes("<script src") &&
        !r.text.includes("cdn.") &&
        r.res.headers.get("cache-control")?.includes("no-store"),
      "authenticated /panel serves the self-contained panel bundle",
      r.text.slice(0, 200)
    );
  }
  {
    const r = await call("/api/users", { method: "POST", body: { name: "", data_limit_gb: 1, days: 30 }, headers: { "x-romak": "" } });
    ok(r.res.status === 403, "mutations require x-romak header");
  }
  const DEFAULT_IPS = "104.16.132.229\n104.17.148.22\n172.64.146.211";
  {
    // Normalize settings so the suite is deterministic across runs.
    const r = await call("/api/settings", { method: "POST", body: { ws_path: "/ws", clean_ips: DEFAULT_IPS, daily_limit_gb: 0, auto_clean_ips: 0, clean_ips_scanned_at: 0, flag_mode: "auto", gaming_mode: 0 } });
    ok(r.res.status === 200 && r.json.clean_ips === DEFAULT_IPS && r.json.auto_clean_ips === 0 && r.json.flag_mode === "auto" && r.json.gaming_mode === 0, "reset settings for deterministic run", r.text);
  }

  // ── Users ──
  let user;
  {
    const r = await call("/api/users", { method: "POST", body: { name: "Ali", data_limit_gb: 1, days: 30, max_conns: 0, note: "تست" } });
    ok(r.res.status === 201 && UUID_RE.test(r.json.user.id), "create user returns uuid");
    user = r.json.user;
    ok(user.status === "active" && user.duration_days === 30 && user.data_limit === 1073741824, "user fields serialized");
    ok(/^[a-f0-9]{24}$/.test(user.sub_token), "sub token generated");
  }
  {
    const r = await call("/api/users", { method: "POST", body: { name: "x", data_limit_gb: -5 } });
    ok(r.res.status === 400, "invalid quota rejected");
  }
  {
    const r = await call(`/api/users/${user.id}`, { method: "PATCH", body: { duration_days: 15, note: "ویرایش شد" } });
    ok(r.res.status === 200 && r.json.user.duration_days === 15 && r.json.user.note === "ویرایش شد", "patch user");
  }
  {
    const r = await call(`/api/users/${user.id}`, { method: "PATCH", body: { duration_days: 30 } });
    ok(r.res.status === 200, "restore duration");
  }

  // ── Links & subscription ──
  let links;
  {
    const r = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(r.res.status === 200, "links endpoint");
    links = r.json;
    ok(links.endpoints.length === 4, "main + 3 clean-IP endpoints", String(links.endpoints.length));
    ok(links.endpoints[0].uri.startsWith(`vless://${user.id}@127.0.0.1:8787:443?`) || links.endpoints[0].uri.startsWith(`vless://${user.id}@127.0.0.1:8787`), "vless uri uses request host", links.endpoints[0].uri);
    ok(links.endpoints[0].uri.includes("type=ws") && links.endpoints[0].uri.includes("security=tls") && links.endpoints[1].uri.includes("@104.16.132.229:443"), "clean IP endpoint generated");
    ok(links.endpoints[0].uri.includes("path=%2Fws&") && !links.endpoints[0].uri.includes("ed=2048"), "plain ws path in link (no early-data flag)");
  }
  {
    const r = await call(`/sub/${user.sub_token}`, { auth: false });
    ok(r.res.status === 200, "sub endpoint");
    const decoded = Buffer.from(r.text.trim(), "base64").toString("utf8");
    ok(decoded.split("\n").length === 4 && decoded.includes(`vless://${user.id}@`), "base64 sub contains 4 links");
    const ui = r.res.headers.get("subscription-userinfo") || "";
    ok(/upload=0; download=\d+; total=1073741824; expire=\d+/.test(ui), "Subscription-Userinfo header", ui);
  }
  {
    const r = await call(`/sub/${user.sub_token}?format=clash`, { auth: false });
    ok(r.res.status === 200 && r.text.includes("proxies:") && r.text.includes(`uuid: ${user.id}`) && r.text.includes("type: vless"), "clash yaml");
    ok((r.text.match(/type: vless/g) || []).length === 4, "clash has 4 proxies");
  }
  {
    const r = await call(`/sub/${user.sub_token}?format=singbox`, { auth: false });
    const cfg = JSON.parse(r.text);
    ok(cfg.outbounds.filter((o) => o.type === "vless").length === 4 && cfg.outbounds[0].transport.type === "ws", "sing-box json");
  }
  {
    const r = await call(`/sub/${user.sub_token}`, { auth: false, headers: { "user-agent": "clash-verge/v2.0" } });
    ok(r.text.includes("proxies:"), "clash detected from user-agent");
  }
  {
    const r = await call(`/status/${user.sub_token}`, { auth: false });
    ok(r.res.status === 200 && r.text.includes("Ali") && r.text.includes(`/sub/${user.sub_token}`), "status page renders");
  }
  {
    const r = await call(`/api/public/status/${user.sub_token}`, { auth: false });
    ok(r.res.status === 200 && r.json.name === "Ali" && r.json.status === "active", "public status API");
    ok(!("id" in r.json) && !("sub_token" in r.json), "public status leaks nothing sensitive");
  }

  // ── Country flag labels on config names ──
  {
    const s = await call("/api/settings", { method: "POST", body: { flag_mode: "DE" } });
    ok(s.json.flag_mode === "DE", "flag_mode saved", s.text);
    const l = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(l.json.flag === "🇩🇪" && l.json.endpoints[0].name === "🇩🇪 Romak-Ali" && l.json.endpoints[1].name === "🇩🇪 Romak-Ali-IP1", "flag prefix on endpoint names", l.json.endpoints[0].name);
    ok(decodeURIComponent(l.json.endpoints[0].uri.split("#").pop()) === "🇩🇪 Romak-Ali", "flag in vless uri fragment");
    const sub = await call(`/sub/${user.sub_token}`, { auth: false });
    const dec = Buffer.from(sub.text.trim(), "base64").toString("utf8").split("\n");
    ok(dec.length === 4 && dec.every((line) => decodeURIComponent(line.split("#").pop()).startsWith("🇩🇪 Romak-Ali")), "flag in subscription link names");
    const clash = await call(`/sub/${user.sub_token}?format=clash`, { auth: false });
    ok(clash.text.includes('name: "🇩🇪 Romak-Ali"') && clash.text.includes('name: "🇩🇪 Romak-Ali-IP1"'), "flag in clash proxy names");
    const sb = await call(`/sub/${user.sub_token}?format=singbox`, { auth: false });
    ok(JSON.parse(sb.text).outbounds.filter((o) => o.type === "vless").length === 4, "singbox still valid in flag mode");
  }
  {
    const off = await call("/api/settings", { method: "POST", body: { flag_mode: "off" } });
    ok(off.json.flag_mode === "off", "flag_mode off saved");
    const l = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(l.json.flag === "" && l.json.endpoints[0].name === "Romak-Ali", "flag off -> plain names", l.json.endpoints[0].name);
    const bad = await call("/api/settings", { method: "POST", body: { flag_mode: "Germany" } });
    ok(bad.res.status === 400, "invalid flag_mode rejected");
    const auto = await call("/api/settings", { method: "POST", body: { flag_mode: "auto" } });
    ok(auto.json.flag_mode === "auto", "flag_mode restored to auto");
    const l2 = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(l2.json.endpoints.length === 4 && l2.json.endpoints[0].name.endsWith("Romak-Ali"), "auto mode names still valid", l2.json.endpoints[0].name);
  }
  {
    const ov = await call("/api/overview");
    ok(ov.json.edge && typeof ov.json.edge.colo === "string" && "edge_flag" in ov.json.edge, "overview exposes edge info", JSON.stringify(ov.json.edge));
  }

  // ── Gaming (low-ping) mode ──
  {
    const s = await call("/api/settings", { method: "POST", body: { gaming_mode: 1 } });
    ok(s.json.gaming_mode === 1, "gaming_mode saved", s.text);
    const l = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(l.json.gaming === true && (l.json.subUrls.gaming || "").endsWith("?gaming=1"), "links expose gaming flag + sub url", JSON.stringify({ g: l.json.gaming, u: l.json.subUrls && l.json.subUrls.gaming }));
    ok(
      l.json.clash.includes('name: "🎮 Romak-Gaming"') && l.json.clash.includes("interval: 60") && l.json.clash.includes("tolerance: 20") && l.json.clash.includes("lazy: false") && l.json.clash.includes("MATCH,🎮 Romak-Gaming"),
      "gaming clash group uses tight url-test"
    );
    const sb = JSON.parse(l.json.singbox);
    const ut = sb.outbounds.find((o) => o.type === "urltest");
    ok(ut && ut.tag === "gaming" && ut.tolerance === 20 && ut.interval === "1m" && ut.outbounds.length === 4 && sb.route.final === "gaming", "gaming sing-box uses urltest outbound", JSON.stringify(ut || null));
    const sub = await call(`/sub/${user.sub_token}?format=clash`, { auth: false });
    ok(sub.text.includes('name: "🎮 Romak-Gaming"') && sub.text.includes("lazy: false") && sub.text.includes("MATCH,🎮 Romak-Gaming"), "gaming clash served from subscription");
    const subOff = await call(`/sub/${user.sub_token}?format=clash&gaming=0`, { auth: false });
    ok(!subOff.text.includes("Romak-Gaming") && subOff.text.includes("interval: 300") && subOff.text.includes("tolerance: 50"), "gaming=0 override disables gaming output");
    const subOn = await call(`/sub/${user.sub_token}?gaming=1&format=clash`, { auth: false });
    ok(subOn.text.includes("Romak-Gaming"), "gaming=1 override enables gaming output");
    const subSb = await call(`/sub/${user.sub_token}?gaming=1&format=singbox`, { auth: false });
    ok(JSON.parse(subSb.text).route.final === "gaming", "singbox gaming override in subscription");
    const exp = await call("/api/export");
    ok(exp.json.settings.gaming_mode === 1, "export includes gaming mode");
    const back = await call("/api/settings", { method: "POST", body: { gaming_mode: 0 } });
    ok(back.json.gaming_mode === 0, "gaming_mode restored off");
    const l2 = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(l2.json.gaming === false && !l2.json.clash.includes("Romak-Gaming") && l2.json.clash.includes("interval: 300") && JSON.parse(l2.json.singbox).route.final === "romak", "gaming off restores normal outputs");
  }

  console.log("— VLESS relay (real TCP through worker) —");
  {
    const res = await runVless(user.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: romak-test\r\nConnection: close\r\n\r\n");
    const head = res.data.subarray(0, 2);
    const text = res.data.subarray(2).toString("utf8");
    ok(res.reason.startsWith("close") || res.data.length > 0, "connection closed cleanly", res.reason);
    ok(head[0] === 0 && head[1] === 0, "VLESS response header [0,0]");
    ok(/^HTTP\/1\.1 200/.test(text) && /Example Domain/i.test(text), "HTTP 200 + Example Domain body through tunnel", text.slice(0, 120));
  }
  {
    // Large-ish response to exercise streaming in many frames.
    const res = await runVless(user.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n", { timeout: 25000 });
    ok(res.data.length > 500, "second connection streams body", String(res.data.length));
  }
  {
    // UDP / DNS through DoH
    const q = dnsQuery("example.com");
    const payload = Buffer.concat([Buffer.from([(q.length >> 8) & 0xff, q.length & 0xff]), q]);
    const res = await runVless(user.id, "1.1.1.1", 53, payload, { cmd: 2, timeout: 15000 });
    const text = res.data.toString("latin1");
    ok(res.data.length > 40 && res.data[0] === 0 && res.data[1] === 0, "UDP DNS response with VLESS header", `len=${res.data.length} reason=${res.reason}`);
    ok(text.includes("example") || res.data.length > 60, "DNS answer returned");
  }
  {
    // Rejections
    const bad = await runVless(randomUUID(), "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n", { timeout: 6000 });
    ok(bad.data.length === 0, "unknown UUID is rejected", bad.reason);
    const blocked = await runVless(user.id, "127.0.0.1", 8080, "GET / HTTP/1.1\r\n\r\n", { timeout: 6000 });
    ok(blocked.data.length === 0, "private/loopback target is rejected", blocked.reason);
  }

  console.log("— Accounting, quota & lifecycle —");
  await new Promise((r) => setTimeout(r, 5500));
  {
    const r = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`).catch(() => null);
    const list = await call("/api/users");
    const u = list.json.users.find((x) => x.id === user.id);
    ok(u.used_bytes > 500, "traffic accounted after flush", String(u.used_bytes));
    ok(u.last_seen > 0, "last connection time recorded on the user", String(u.last_seen));
    const ov = await call("/api/overview");
    const edge = ov.json.edge || {};
    if (edge.colo) {
      ok(u.last_colo === edge.colo && u.last_edge_country === edge.edge_country && (!edge.edge_country || u.last_flag === edge.edge_flag), "serving colo + flag recorded", `${u.last_colo} ${u.last_flag} vs ${edge.colo} ${edge.edge_flag}`);
    }
  }
  {
    const r = await call("/api/overview");
    ok(r.json.stats.users >= 1 && r.json.stats.used_bytes > 500, "overview stats aggregate usage", JSON.stringify(r.json.stats));
  }
  {
    // Tiny-quota user: first request consumes the quota, second must be rejected.
    const c = await call("/api/users", { method: "POST", body: { name: "Tiny", data_limit_gb: 0.0000005, days: 0 } });
    const tiny = c.json.user;
    const first = await runVless(tiny.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n", { timeout: 15000 });
    ok(first.data.length > 100, "tiny-quota user connects once");
    const second = await runVless(tiny.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n", { timeout: 6000 });
    ok(second.data.length === 0, "quota exhausted user is rejected");
    const list = await call("/api/users");
    const t = list.json.users.find((x) => x.id === tiny.id);
    ok(t.status === "quota", "status shows quota", t.status);
    const reset = await call(`/api/users/${tiny.id}/reset`, { method: "POST" });
    ok(reset.json.user.used_bytes === 0 && reset.json.user.status === "active", "reset clears usage");
    const del = await call(`/api/users/${tiny.id}`, { method: "DELETE" });
    ok(del.json.ok, "delete user");
  }
  {
    // Disabled user cannot connect.
    const c = await call("/api/users", { method: "POST", body: { name: "Off", days: 0 } });
    const off = c.json.user;
    await call(`/api/users/${off.id}`, { method: "PATCH", body: { enabled: false } });
    const res = await runVless(off.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n", { timeout: 6000 });
    ok(res.data.length === 0, "disabled user is rejected");
    await call(`/api/users/${off.id}`, { method: "DELETE" });
  }
  {
    // Rotate changes uuid + token, old one stops working.
    const r = await call(`/api/users/${user.id}/rotate`, { method: "POST" });
    const rotated = r.json.user;
    ok(rotated.id !== user.id && rotated.sub_token !== user.sub_token, "rotate issues new uuid + token");
    const old = await runVless(user.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n", { timeout: 6000 });
    ok(old.data.length === 0, "old uuid rejected after rotate");
    const neu = await runVless(rotated.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n", { timeout: 15000 });
    ok(neu.data.length > 100, "new uuid works after rotate");
    user = rotated;
  }
  {
    // Settings: ws path change moves the endpoint.
    const s = await call("/api/settings", { method: "POST", body: { clean_ips: "104.16.1.2\n104.17.3.4", ws_path: "/stream" } });
    ok(s.json.ws_path === "/stream" && s.json.clean_ips === "104.16.1.2\n104.17.3.4", "settings saved", s.text);
    const r = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(r.json.endpoints[0].uri.includes("path=%2Fstream&") && r.json.endpoints.length === 3, "links follow new ws path + clean IPs");
    const wrongPath = await new Promise((resolve) => {
      const ws = new WebSocket(`${WS_BASE}/ws`);
      ws.onopen = () => resolve("open");
      ws.onerror = () => resolve("rejected");
      ws.onclose = () => resolve("rejected");
    });
    ok(wrongPath === "rejected", "old ws path rejected");
    const back = await call("/api/settings", { method: "POST", body: { ws_path: "/ws", clean_ips: "104.16.132.229\n104.17.148.22\n172.64.146.211" } });
    ok(back.json.ws_path === "/ws", "restore settings");
  }
  {
    // Worker-wide daily traffic cap (anti-runaway valve)
    const s0 = await call("/api/settings");
    ok(s0.json.daily_limit_gb === 0 && s0.json.daily_used > 500, "daily usage tracked", s0.text);
    const neg = await call("/api/settings", { method: "POST", body: { daily_limit_gb: -1 } });
    ok(neg.res.status === 400, "negative daily cap rejected");
    const capOn = await call("/api/settings", { method: "POST", body: { daily_limit_gb: 0.0000001 } });
    ok(capOn.json.daily_limit_gb === 0.0000001 && capOn.json.daily_limit_bytes > 0, "daily cap saved", capOn.text);
    const blocked = await runVless(user.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n", { timeout: 6000 });
    ok(blocked.data.length === 0, "connection rejected when daily cap reached", blocked.reason);
    const capOff = await call("/api/settings", { method: "POST", body: { daily_limit_gb: 0 } });
    ok(capOff.json.daily_limit_gb === 0, "daily cap removed");
    const allowed = await runVless(user.id, "example.com", 80, "GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n", { timeout: 15000 });
    ok(allowed.data.length > 100, "connection works again after removing daily cap", String(allowed.data.length));
  }
  {
    // Automatic clean-IP discovery: the fresh list fully replaces the old one.
    const r = await call("/api/clean-ips/scan", { method: "POST", body: {} });
    ok(r.res.status === 200 && r.json.scan && r.json.scan.results.length === 6, "clean-IP scan finds 6 fresh IPs", r.text.slice(0, 200));
    const found = r.json.scan.results.map((x) => x.ip);
    ok(found.every((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) && r.json.scan.found >= 6 && r.json.scan.tried >= 6, "scan resolves worker edges and fills verified pool", JSON.stringify(r.json.scan && { found: r.json.scan.found, tried: r.json.scan.tried, ranges: r.json.scan.ranges }));
    const saved = String(r.json.clean_ips).split("\n").filter(Boolean);
    ok(saved.length === 6 && saved.join(",") === found.join(",") && r.json.clean_ips_scanned_at > 0, "clean-IP list replaced and timestamped", r.json.clean_ips);
    ok(r.json.clean_ips_scanned_at > 0 && saved.every((ip) => found.includes(ip)), "previous clean IP list fully replaced");
    const l = await call(`/api/users/${user.id}/links?base=${encodeURIComponent(BASE)}`);
    ok(l.json.endpoints.length === 7 && l.json.endpoints.slice(1).every((ep) => saved.includes(ep.address)), "links use the new clean IPs", String(l.json.endpoints.length));
    const back = await call("/api/settings", { method: "POST", body: { clean_ips: DEFAULT_IPS, ws_path: "/ws", auto_clean_ips: 1 } });
    ok(back.json.clean_ips === DEFAULT_IPS && back.json.auto_clean_ips === 1, "restore default clean IPs");
  }
  {
    // Export / import
    const exp = await call("/api/export");
    ok(exp.json.users.length >= 1 && exp.json.settings.ws_path === "/ws" && exp.json.settings.daily_limit_gb === 0 && exp.json.settings.flag_mode === "auto", "export backup");
    const imp = await call("/api/import", { method: "POST", body: exp.json });
    ok(imp.json.ok && imp.json.imported >= 1, "import backup");
  }
  {
    // Password change
    const bad = await call("/api/password", { method: "POST", body: { current: "nope", next: "NewPass-12345" } });
    ok(bad.res.status === 401, "password change requires current password");
    const good = await call("/api/password", { method: "POST", body: { current: PASSWORD, next: "NewPass-12345" } });
    ok(good.json.ok, "password changed");
    const out = await call("/api/logout", { method: "POST" });
    ok(out.json.ok, "logout");
    const denied = await call("/api/overview");
    ok(denied.res.status === 401, "logged out session rejected");
    const login = await call("/api/login", { method: "POST", body: { password: "NewPass-12345" }, auth: false });
    ok(login.res.status === 200, "login with new password");
    const restore = await call("/api/password", { method: "POST", body: { current: "NewPass-12345", next: PASSWORD } });
    ok(restore.json && restore.json.ok, "password restored for reruns");
  }
  {
    const nf = await call("/nope", { auth: false });
    ok(nf.res.status === 404, "unknown route 404");
    const subs = await call("/sub/000000000000000000000000", { auth: false });
    ok(subs.res.status === 404, "unknown subscription 404");
  }

  console.log(`\nAll ${passed} checks passed.`);
}

main().catch((err) => {
  console.error("\nTEST FAILED:", err.message);
  process.exit(1);
});
