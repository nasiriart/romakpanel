// Config link + subscription builders (VLESS, Clash/Mihomo YAML, Sing-box JSON).

import { utf8ToB64 } from "./crypto.js";

export function hostFromRequest(request) {
  const url = new URL(request.url);
  return url.host;
}

export function formatHostForUri(address) {
  // Bracket IPv6 literals only; leave host:port (local dev) and domains untouched.
  if (address.includes(":") && !address.startsWith("[") && !/^[^:[\]]+:\d+$/.test(address)) return `[${address}]`;
  return address;
}

// NOTE: the WebSocket path must NOT carry `?ed=2048`. Real clients (Xray,
// sing-box, Mihomo) treat that flag as Xray-style early data: Xray sends the
// VLESS header inside the upgrade request and waits for a handshake a Worker
// cannot complete, while sing-box/Mihomo mis-encode or stall on it. With the
// plain ws path all three connect fine; early data is only an optimization.

export function wsPathPlain(wsPath) {
  return String(wsPath || "/ws").split("?")[0] || "/ws";
}

/**
 * List of endpoint variants for a user: main domain first, then clean IPs.
 * `opts.flag` (optional flag emoji, e.g. "🇩🇪") is prefixed to every name so
 * clients show which Cloudflare edge country serves the config.
 */
export function buildEndpoints(user, host, cleanIps, opts = {}) {
  const safeName = String(user.name || "user").replace(/[^\w\u0600-\u06FF.-]+/g, "-").replace(/^-+|-+$/g, "") || "user";
  const flag = String(opts.flag || "").trim();
  const pre = flag ? `${flag} ` : "";
  const list = [{ key: "main", label: "اصلی", name: `${pre}Romak-${safeName}`, address: host, host }];
  cleanIps.forEach((ip, i) => {
    list.push({ key: `ip${i + 1}`, label: `آی‌پی ${i + 1}`, name: `${pre}Romak-${safeName}-IP${i + 1}`, address: ip, host });
  });
  return list;
}

export function buildVlessLink(user, endpoint, wsPath) {
  const path = encodeURIComponent(wsPathPlain(wsPath));
  const h = encodeURIComponent(endpoint.host);
  const addr = formatHostForUri(endpoint.address);
  const params = [
    "encryption=none",
    "security=tls",
    `sni=${h}`,
    "fp=chrome",
    "type=ws",
    `host=${h}`,
    `path=${path}`,
    "alpn=http%2F1.1",
  ].join("&");
  return `vless://${user.id}@${addr}:443?${params}#${encodeURIComponent(endpoint.name)}`;
}

function yamlString(value) {
  return JSON.stringify(String(value));
}

export function buildClash(user, endpoints, wsPath, opts = {}) {
  // Plain ws path — see the note above about `?ed=2048`.
  const path = wsPathPlain(wsPath);
  // Gaming (low-ping) mode: Clash/Mihomo re-tests every config much more often
  // (60s instead of 300s) with a tight tolerance (20ms instead of 50ms) and
  // never skips the test lazily, so it always settles on the lowest-latency
  // endpoint for the client's current network.
  const gaming = !!(opts && opts.gaming);
  const groupName = gaming ? "🎮 Romak-Gaming" : "Romak";
  const lines = [
    "mixed-port: 7890",
    "allow-lan: false",
    "mode: rule",
    "log-level: info",
    "ipv6: true",
    "proxies:",
  ];
  for (const ep of endpoints) {
    lines.push(`  - name: ${yamlString(ep.name)}`);
    lines.push("    type: vless");
    lines.push(`    server: ${yamlString(ep.address)}`);
    lines.push("    port: 443");
    lines.push(`    uuid: ${user.id}`);
    lines.push("    network: ws");
    lines.push("    tls: true");
    lines.push("    udp: true");
    lines.push(`    servername: ${yamlString(ep.host)}`);
    lines.push("    client-fingerprint: chrome");
    lines.push("    ws-opts:");
    lines.push(`      path: ${yamlString(path)}`);
    lines.push("      headers:");
    lines.push(`        Host: ${yamlString(ep.host)}`);
  }
  lines.push("proxy-groups:");
  lines.push(`  - name: ${yamlString(groupName)}`);
  lines.push("    type: url-test");
  // NOTE: must not be a Cloudflare-hosted URL (cp.cloudflare.com etc.) — a
  // Worker cannot open TCP sockets to Cloudflare's own IPs, so a CF-hosted
  // health-check URL would always time out even on a healthy tunnel.
  lines.push(`    url: ${yamlString("http://www.gstatic.com/generate_204")}`);
  lines.push(`    interval: ${gaming ? 60 : 300}`);
  lines.push(`    tolerance: ${gaming ? 20 : 50}`);
  if (gaming) lines.push("    lazy: false");
  lines.push("    proxies:");
  for (const ep of endpoints) lines.push(`      - ${yamlString(ep.name)}`);
  lines.push("rules:");
  lines.push("  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve");
  lines.push("  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve");
  lines.push("  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve");
  lines.push("  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve");
  lines.push(`  - MATCH,${groupName}`);
  return lines.join("\n") + "\n";
}

export function buildSingBox(user, endpoints, wsPath, opts = {}) {
  // Plain ws path — see the note above about `?ed=2048`.
  const path = wsPathPlain(wsPath);
  // Gaming (low-ping) mode: sing-box gets a urltest outbound that re-tests
  // every config each minute with a 20ms tolerance and routes everything
  // through the fastest one.
  const gaming = !!(opts && opts.gaming);
  const outbounds = endpoints.map((ep, i) => ({
    type: "vless",
    tag: i === 0 ? "romak" : `romak-${i}`,
    server: ep.address,
    server_port: 443,
    uuid: user.id,
    tls: {
      enabled: true,
      server_name: ep.host,
      utls: { enabled: true, fingerprint: "chrome" },
    },
    transport: {
      type: "ws",
      path,
      headers: { Host: ep.host },
    },
  }));
  const all = [...outbounds, { type: "direct", tag: "direct" }];
  let final = "romak";
  if (gaming) {
    all.push({
      type: "urltest",
      tag: "gaming",
      outbounds: outbounds.map((o) => o.tag),
      url: "http://www.gstatic.com/generate_204",
      interval: "1m",
      tolerance: 20,
    });
    final = "gaming";
  }
  const config = {
    log: { level: "info" },
    inbounds: [{ type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 2080 }],
    outbounds: all,
    route: {
      rules: [{ ip_is_private: true, outbound: "direct" }],
      final,
    },
  };
  return JSON.stringify(config, null, 2);
}

export function buildVlessSubscription(user, endpoints, wsPath) {
  return endpoints.map((ep) => buildVlessLink(user, ep, wsPath)).join("\n");
}

export function buildSubscription(user, endpoints, wsPath, format, opts = {}) {
  if (format === "clash") return { body: buildClash(user, endpoints, wsPath, opts), contentType: "text/yaml; charset=utf-8" };
  if (format === "singbox") return { body: buildSingBox(user, endpoints, wsPath, opts), contentType: "application/json; charset=utf-8" };
  const text = buildVlessSubscription(user, endpoints, wsPath);
  return { body: utf8ToB64(text), contentType: "text/plain; charset=utf-8" };
}

export function detectFormat(url, request) {
  const f = (url.searchParams.get("format") || "").toLowerCase();
  if (f === "clash" || f === "mihomo" || f === "yaml") return "clash";
  if (f === "singbox" || f === "sing-box" || f === "sb") return "singbox";
  if (f === "vless" || f === "base64" || f === "b64") return "vless";
  const ua = (request.headers.get("User-Agent") || "").toLowerCase();
  if (ua.includes("clash") || ua.includes("mihomo") || ua.includes("stash")) return "clash";
  if (ua.includes("sing-box") || ua.includes("singbox")) return "singbox";
  return "vless";
}
