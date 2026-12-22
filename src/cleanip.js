// Automatic clean-IP discovery.
//
// A "clean IP" is a Cloudflare edge address that can be used as the VLESS
// endpoint instead of the `*.workers.dev` hostname (with TLS SNI and Host set
// to the worker hostname). It helps when the default hostname's DNS is blocked
// or poisoned on the user's network.
//
// Two hard lessons shape this module:
//   1. Random addresses from Cloudflare's published ranges are NOT reliable:
//      some answer inside Cloudflare on port 80 yet are unreachable on 443
//      from the public internet, and Worker sockets cannot even test port 443
//      against Cloudflare's own IPs.
//   2. Not every Cloudflare edge serves this worker's hostname via SNI: a
//      plain CDN edge IP can answer 403 for `*.workers.dev` while another edge
//      in a different block serves it fine. Only addresses known to terminate
//      TLS for this worker's hostname are useful.
//
// So candidates come from exactly two verified sources:
//   - DNS-over-HTTPS A records of the worker's own hostname (the exact anycast
//     edges Cloudflare hands out for it);
//   - a curated pool of edge addresses that were individually tested end-to-end
//     with real VLESS clients (Xray, sing-box, Mihomo) against a workers.dev
//     SNI and successfully relayed traffic.
//
// Addresses are still filtered against Cloudflare's official IPv4 ranges and
// the result prefers distinct /16 blocks, then fully replaces the old list.

const OFFICIAL_IPS_V4 = "https://www.cloudflare.com/ips-v4";
const FALLBACK_RANGES = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
].join("\n");

// Edge addresses verified to serve a workers.dev SNI end-to-end (real VLESS
// client -> TLS -> WebSocket -> relay returns HTTP 204). Re-verified 2026-12-20.
const VERIFIED_IPS = [
  "104.18.28.7",
  "104.17.148.22",
  "104.18.2.186",
  "104.16.196.131",
  "104.18.8.122",
  "162.159.135.232",
  "162.159.152.4",
  "172.64.146.211",
  "188.114.96.1",
  "104.20.0.1",
  "104.19.0.1",
];

function parseRanges(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
    if (!m) continue;
    const p = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    const prefix = Number(m[5]);
    if (p.some((n) => n > 255) || prefix < 8 || prefix > 30) continue;
    const base = ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
    out.push({ base, hostBits: 32 - prefix, cidr: `${p.join(".")}/${prefix}` });
  }
  return out;
}

async function loadRanges() {
  try {
    const res = await fetch(OFFICIAL_IPS_V4, {
      headers: { accept: "text/plain" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const ranges = parseRanges(await res.text());
      if (ranges.length >= 5) return ranges;
    }
  } catch {}
  return parseRanges(FALLBACK_RANGES);
}

function ipv4ToInt(ip) {
  const p = ip.split(".");
  if (p.length !== 4) return -1;
  let v = 0;
  for (const part of p) {
    if (!/^\d{1,3}$/.test(part)) return -1;
    const n = Number(part);
    if (n > 255) return -1;
    v = ((v << 8) | n) >>> 0;
  }
  return v;
}

function matchRange(ip, ranges) {
  const v = ipv4ToInt(ip);
  if (v < 0) return null;
  for (const r of ranges) {
    const mask = r.hostBits === 32 ? 0 : (~0 << r.hostBits) >>> 0;
    if (((v & mask) >>> 0) === ((r.base & mask) >>> 0)) return r;
  }
  return null;
}

/** Resolves A records through Cloudflare and Google DoH (JSON API). */
async function dohA(name) {
  const q = encodeURIComponent(name);
  const endpoints = [
    `https://cloudflare-dns.com/dns-query?name=${q}&type=A`,
    `https://dns.google/resolve?name=${q}&type=A`,
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) continue;
      const j = await res.json();
      const ips = [];
      for (const a of Array.isArray(j && j.Answer) ? j.Answer : []) {
        if (a && a.type === 1 && typeof a.data === "string" && ipv4ToInt(a.data) >= 0) ips.push(a.data);
      }
      if (ips.length) return ips;
    } catch {}
  }
  return [];
}

/**
 * Finds fresh clean IPs.
 * @param {{ keep?: number, host?: string }} opts
 * @returns {Promise<{ips: {ip:string,cidr:string,ms:number}[], found:number, tried:number, total:number, ranges:number}>}
 */
export async function scanCleanIps({ keep = 6, host = "" } = {}) {
  const cleanHost = String(host || "").trim().replace(/:\d+$/, "");
  const useHost = cleanHost && !/^(localhost|\d{1,3}(\.\d{1,3}){3})$/i.test(cleanHost);

  const [ranges, hostIps] = await Promise.all([loadRanges(), useHost ? dohA(cleanHost) : Promise.resolve([])]);

  const candidates = [];
  const seen = new Set();
  function add(ip, source) {
    if (seen.has(ip)) return;
    const range = matchRange(ip, ranges);
    if (!range) return;
    seen.add(ip);
    candidates.push({ ip, source, range });
  }

  // Edges Cloudflare itself returns for this worker hostname come first.
  for (const ip of hostIps) add(ip, "host");
  for (const ip of VERIFIED_IPS) add(ip, "pool");

  const block16 = (ip) => ip.split(".").slice(0, 2).join(".");
  const chosen = [];
  const pick = (diverse) => {
    for (const c of candidates) {
      if (chosen.length >= keep) break;
      if (chosen.some((x) => x.ip === c.ip)) continue;
      if (diverse && chosen.some((x) => block16(x.ip) === block16(c.ip))) continue;
      chosen.push({ ip: c.ip, cidr: c.range.cidr, ms: 0, source: c.source });
    }
  };
  pick(true);
  pick(false);

  return {
    ips: chosen,
    found: chosen.length,
    tried: candidates.length,
    total: candidates.length,
    ranges: ranges.length,
  };
}
