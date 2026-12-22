// Admin authentication: PBKDF2 password hashes, HMAC-signed session cookies,
// simple per-IP brute-force throttling.

import { b64urlEncode, b64urlDecode, hmacSignHex, pbkdf2Hex, timingSafeEqual, randomHex } from "./crypto.js";
import { getSettings, setSetting } from "./store.js";

const COOKIE = "romak_session";
const SESSION_TTL = 7 * 86400 * 1000;

export function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k) out[k] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function cookieHeader(value, maxAgeSec) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

export async function isInitialized(env) {
  const s = await getSettings(env);
  return Boolean(s.admin_hash && s.admin_salt && s.secret);
}

export async function setAdminPassword(env, password) {
  const salt = randomHex(16);
  const hash = await pbkdf2Hex(password, salt);
  await setSetting(env, "admin_salt", salt);
  await setSetting(env, "admin_hash", hash);
}

export async function verifyPassword(env, password) {
  const s = await getSettings(env);
  if (!s.admin_hash || !s.admin_salt) return false;
  const hash = await pbkdf2Hex(String(password || ""), s.admin_salt);
  return timingSafeEqual(hash, s.admin_hash);
}

export async function createSession(env) {
  const s = await getSettings(env);
  const payload = b64urlEncode(JSON.stringify({ e: Date.now() + SESSION_TTL, r: randomHex(4) }));
  const sig = await hmacSignHex(s.secret, payload);
  return { token: `${payload}.${sig}`, maxAge: Math.floor(SESSION_TTL / 1000) };
}

export async function verifySession(env, request) {
  const token = parseCookies(request)[COOKIE];
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const s = await getSettings(env);
  if (!s.secret) return false;
  const expected = await hmacSignHex(s.secret, payload);
  if (!timingSafeEqual(sig, expected)) return false;
  try {
    const data = JSON.parse(b64urlDecode(payload));
    return typeof data.e === "number" && data.e > Date.now();
  } catch {
    return false;
  }
}

export function sessionCookieHeader(token, maxAge) {
  return cookieHeader(token, maxAge);
}

export function clearCookieHeader() {
  return cookieHeader("", 0);
}

// ── Login throttling (per isolate, best-effort) ──────────────────────────────
const attempts = new Map(); // ip -> { count, until }
const WINDOW = 10 * 60 * 1000;
const MAX_ATTEMPTS = 12;

export function loginBlocked(ip) {
  const rec = attempts.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.until) {
    attempts.delete(ip);
    return false;
  }
  return rec.count >= MAX_ATTEMPTS;
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (!rec || now > rec.until) attempts.set(ip, { count: 1, until: now + WINDOW });
  else rec.count++;
  if (attempts.size > 5000) attempts.clear();
}

export function clearLoginFailures(ip) {
  attempts.delete(ip);
}
