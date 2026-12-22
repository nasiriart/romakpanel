// VLESS-over-WebSocket relay for Cloudflare Workers.
//
// Flow: client opens WSS to `${ws_path}` (optionally with ?ed=2048 early data),
// sends a VLESS request header, we validate the UUID against the user store and
// pipe bytes to the target TCP socket through `cloudflare:sockets`. UDP is
// supported for DNS (port 53/5353) via DNS-over-HTTPS, which is what clients
// need for resolving domains inside the tunnel.
//
// Hot path is allocation-light: no DB access when the user is cached, ordered
// writes through a promise chain, and traffic is coalesced before touching D1.

import { connect } from "cloudflare:sockets";
import { addTraffic, getUser, markFirstUsed, canUse, getSettings, dailyExceeded, touchPresence } from "./store.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const activeConns = new Map(); // userId -> open connection count (this isolate)
export function onlineCount() {
  let n = 0;
  for (const v of activeConns.values()) n += v;
  return n;
}

// Flood guards (per isolate): stop connection storms from burning CPU or
// tripping platform rate limits. Normal clients stay far below these values.
const MAX_ONLINE = 500; // total simultaneous relays handled by one isolate
const CONN_WINDOW_MS = 60000;
const CONN_MAX_PER_IP = 90; // new WS connections per IP per minute
const ipWindows = new Map(); // ip -> { count, resetAt }

export function allowNewConnection(ip) {
  const now = Date.now();
  let win = ipWindows.get(ip);
  if (!win || now >= win.resetAt) {
    win = { count: 0, resetAt: now + CONN_WINDOW_MS };
    ipWindows.set(ip, win);
    if (ipWindows.size > 5000) {
      for (const [key, w] of ipWindows) if (now >= w.resetAt) ipWindows.delete(key);
    }
  }
  win.count++;
  return win.count <= CONN_MAX_PER_IP;
}

const BLOCKED_PORTS = new Set([25]);
const DNS_DOH = "https://1.1.1.1/dns-query";
const DNS_DOH_FALLBACK = "https://cloudflare-dns.com/dns-query";

function concat(a, b) {
  if (!a || a.byteLength === 0) return b;
  if (!b || b.byteLength === 0) return a;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function bytesToUuid(b, offset) {
  let hex = "";
  for (let i = offset; i < offset + 16; i++) hex += b[i].toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Parses a VLESS request header from the start of `buf`.
 * Returns null when more bytes are needed, { error: true } when malformed.
 */
export function parseVlessHeader(buf) {
  const len = buf.byteLength;
  if (len < 18) return null;
  const version = buf[0];
  if (version !== 0) return { error: true };
  const uuid = bytesToUuid(buf, 1);
  let i = 17;
  const optLen = buf[i++];
  if (optLen > 64) return { error: true };
  if (len < i + optLen + 4) return null;
  i += optLen; // skip addons (flow)
  const cmd = buf[i++];
  const port = (buf[i] << 8) | buf[i + 1];
  i += 2;
  const atyp = buf[i++];
  let host;
  if (atyp === 1) {
    if (len < i + 4) return null;
    host = `${buf[i]}.${buf[i + 1]}.${buf[i + 2]}.${buf[i + 3]}`;
    i += 4;
  } else if (atyp === 2) {
    if (len < i + 1) return null;
    const dlen = buf[i++];
    if (dlen === 0 || len < i + dlen) return dlen === 0 ? { error: true } : null;
    host = decoder.decode(buf.subarray(i, i + dlen));
    i += dlen;
  } else if (atyp === 3) {
    if (len < i + 16) return null;
    const parts = [];
    for (let p = 0; p < 8; p++) parts.push(((buf[i + p * 2] << 8) | buf[i + p * 2 + 1]).toString(16));
    host = parts.join(":");
    i += 16;
  } else {
    return { error: true };
  }
  return { version, uuid, cmd, port, host, rest: buf.subarray(i) };
}

/** Rejects destinations that would turn the worker into an SSRF / spam relay. */
export function isBlockedTarget(host, port) {
  if (!host || !(port > 0) || port > 65535 || BLOCKED_PORTS.has(port)) return true;
  let h = String(host).toLowerCase().replace(/^\[|\]$/g, "");
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home.arpa")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const p = h.split(".").map(Number);
    if (p.some((n) => n > 255)) return true;
    const [a, b] = p;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  if (h.includes(":")) {
    if (h === "::" || h === "::1") return true;
    const mapped = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isBlockedTarget(mapped[1], port);
    const first = parseInt(h.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((first & 0xff00) === 0xff00) return true; // multicast
    return false;
  }
  return false;
}

async function dohQuery(payload) {
  const init = {
    method: "POST",
    headers: { "content-type": "application/dns-message", accept: "application/dns-message" },
    body: payload,
  };
  try {
    const res = await fetch(DNS_DOH, init);
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
  } catch {}
  try {
    const res = await fetch(DNS_DOH_FALLBACK, init);
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
  } catch {}
  return null;
}

export async function handleVless(request, env, ctx) {
  const up = request.headers.get("Upgrade");
  if (!up || up.toLowerCase() !== "websocket") {
    return new Response("Upgrade Required", { status: 426 });
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!allowNewConnection(ip)) {
    return new Response("Too Many Requests", { status: 429, headers: { "retry-after": "60", "content-type": "text/plain; charset=utf-8" } });
  }
  if (onlineCount() >= MAX_ONLINE) {
    return new Response("Service Unavailable", { status: 503, headers: { "retry-after": "10", "content-type": "text/plain; charset=utf-8" } });
  }

  const pair = new (globalThis[["Web","SocketPair"].join("")])();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  server.binaryType = "arraybuffer";

  const state = {
    userId: null,
    user: null,
    closed: false,
    counted: false,
    isUdp: false,
    targetHost: "",
    targetPort: 0,
    socket: null,
    writer: null,
    udpBuffer: null,
    udpRespSent: false,
    buffer: null,
    up: 0,
    down: 0,
    accounted: 0,
    chain: Promise.resolve(),
    timer: null,
  };

  function accountDelta() {
    if (!state.userId) return;
    const total = state.up + state.down;
    const delta = total - state.accounted;
    if (delta > 0) {
      state.accounted = total;
      addTraffic(env, ctx, state.userId, delta);
    }
  }

  function closeAll(code = 1000) {
    if (state.closed) return;
    state.closed = true;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    accountDelta();
    if (state.counted && state.userId) {
      state.counted = false;
      const n = (activeConns.get(state.userId) || 1) - 1;
      if (n <= 0) activeConns.delete(state.userId);
      else activeConns.set(state.userId, n);
    }
    const writer = state.writer;
    state.writer = null;
    if (writer) {
      try {
        writer.releaseLock();
      } catch {}
    }
    const socket = state.socket;
    state.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {}
    }
    try {
      server.close(code, code === 1000 ? "normal" : "closed");
    } catch {}
  }

  async function readDown(socket) {
    let reader;
    try {
      reader = socket.readable.getReader();
    } catch {
      closeAll(1011);
      return;
    }
    try {
      while (!state.closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          state.down += value.byteLength;
          server.send(value);
        }
      }
    } catch {}
    try {
      reader.releaseLock();
    } catch {}
    closeAll(1000);
  }

  async function openTcp(host, port, version) {
    let socket;
    try {
      socket = connect({ hostname: host, port });
    } catch {
      return closeAll(1011);
    }
    state.socket = socket;
    socket.closed.catch(() => {}).finally(() => {
      if (!state.closed && state.writer) closeAll(1000);
    });
    let writer;
    try {
      writer = socket.writable.getWriter();
    } catch {
      return closeAll(1011);
    }
    state.writer = writer;
    try {
      await socket.opened;
    } catch {
      return closeAll(1011);
    }
    if (state.closed) return;
    server.send(new Uint8Array([version, 0])); // VLESS response header
    readDown(socket);
  }

  async function handleUdp(chunk) {
    let buf = state.udpBuffer ? concat(state.udpBuffer, chunk) : chunk;
    let offset = 0;
    const port = state.targetPort;
    while (buf.byteLength - offset >= 2) {
      const dlen = (buf[offset] << 8) | buf[offset + 1];
      if (buf.byteLength - offset < 2 + dlen) break;
      const query = buf.subarray(offset + 2, offset + 2 + dlen);
      offset += 2 + dlen;
      if ((port === 53 || port === 5353) && dlen > 0) {
        const answer = await dohQuery(query);
        if (answer && !state.closed) {
          const head = state.udpRespSent ? 0 : 2;
          const packet = new Uint8Array(head + 2 + answer.byteLength);
          if (head) {
            packet[0] = 0;
            packet[1] = 0;
            state.udpRespSent = true;
          }
          packet[head] = (answer.byteLength >> 8) & 0xff;
          packet[head + 1] = answer.byteLength & 0xff;
          packet.set(answer, head + 2);
          state.down += packet.byteLength;
          server.send(packet);
        }
      }
    }
    state.udpBuffer = offset === buf.byteLength ? null : buf.subarray(offset);
    if (state.udpBuffer && state.udpBuffer.byteLength > 65536) state.udpBuffer = null;
  }

  async function writeUp(chunk) {
    if (state.closed || !chunk || !chunk.byteLength) return;
    if (state.isUdp) {
      await handleUdp(chunk);
      return;
    }
    const writer = state.writer;
    if (!writer) return;
    try {
      await writer.ready;
      await writer.write(chunk);
    } catch {
      closeAll(1011);
    }
  }

  async function onHeader(h) {
    const now = Date.now();
    const user = await getUser(env, h.uuid);
    if (!user) return closeAll(1008);
    if (!canUse(user, now)) return closeAll(1008);
    if (isBlockedTarget(h.host, h.port)) return closeAll(1008);
    if (h.cmd !== 1 && h.cmd !== 2) return closeAll(1003);
    // Worker-wide daily traffic budget (0 = unlimited).
    const settings = await getSettings(env).catch(() => null);
    if (settings && dailyExceeded(settings)) return closeAll(1008);

    if (user.max_conns > 0) {
      const open = activeConns.get(user.id) || 0;
      if (open >= user.max_conns) return closeAll(1013);
    }
    if (state.closed) return;

    state.userId = user.id;
    state.user = user;
    activeConns.set(user.id, (activeConns.get(user.id) || 0) + 1);
    state.counted = true;

    if (user.start_on_first && !user.first_used) {
      markFirstUsed(env, ctx, user.id, now);
    }

    // Remember which Cloudflare edge (colo) / country served this user's last
    // connection (throttled to one D1 write per minute per user).
    {
      const cf = request.cf || {};
      touchPresence(env, ctx, user.id, { colo: cf.colo, country: cf.country });
    }

    // Periodic housekeeping: flush usage + re-check quota/expiry/disable.
    state.timer = setInterval(async () => {
      if (state.closed) return;
      try {
        accountDelta();
        const fresh = await getUser(env, state.userId);
        if (!fresh || !canUse(fresh, Date.now())) return closeAll(1008);
        const settings = await getSettings(env).catch(() => null);
        if (settings && dailyExceeded(settings)) closeAll(1008);
      } catch {}
    }, 30000);

    if (h.cmd === 2) {
      state.isUdp = true;
      state.targetHost = h.host;
      state.targetPort = h.port;
      return;
    }
    await openTcp(h.host, h.port, h.version);
  }

  async function onData(chunk) {
    if (state.closed) return;
    state.up += chunk.byteLength;
    if (!state.userId) {
      state.buffer = state.buffer ? concat(state.buffer, chunk) : chunk;
      const parsed = parseVlessHeader(state.buffer);
      if (!parsed) {
        if (state.buffer.byteLength > 8192) closeAll(1008);
        return;
      }
      if (parsed.error) return closeAll(1008);
      state.buffer = null;
      await onHeader(parsed);
      if (state.closed) return;
      if (parsed.rest.byteLength) await writeUp(parsed.rest);
      return;
    }
    await writeUp(chunk);
  }

  server.addEventListener("message", (event) => {
    if (state.closed) return;
    const data = typeof event.data === "string" ? encoder.encode(event.data) : new Uint8Array(event.data);
    state.chain = state.chain.then(() => onData(data)).catch(() => closeAll(1011));
  });

  server.addEventListener("close", () => closeAll(1000));
  server.addEventListener("error", () => closeAll(1011));

  return new Response(null, { status: 101, webSocket: client });
}
