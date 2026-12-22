# ⚡ Romak

A fast, lightweight **VLESS-over-WebSocket panel for Cloudflare Workers** — built from scratch as a single self-contained worker (~166 kB, string literals encoded at build time — see [Why it stays under the radar](#why-it-stays-under-the-radar)) with an admin panel, subscription server, config builder and relay in one place.

فارسی: [README.fa.md](README.fa.md)

## Features

- **VLESS-WS relay** over a plain WebSocket path (compatible with Xray, sing-box and Mihomo), full TCP streaming and DNS over DoH (UDP/53).
- **User management**: quota (GB), expiry (days, optional start-on-first-connect), max concurrent connections, enable/disable, reset usage, UUID rotation.
- **Multi-format subscriptions**: Base64 VLESS links, Clash/Mihomo YAML, Sing-box JSON with `Subscription-Userinfo`.
- **Clean IP configs, found automatically**: the worker resolves its own hostname via DNS-over-HTTPS and combines those edges with a pool of addresses individually tested end-to-end (Xray, sing-box, Mihomo) against a workers.dev SNI, keeps only addresses inside Cloudflare's official ranges, and replaces the whole clean-IP list with 6 addresses from distinct /16 blocks. Auto-scan runs **every 3 hours** via Cron Trigger (and, as a fallback, on panel open whenever the last scan is older than 3 hours); there is also a manual button. Every user then gets the main domain config plus the fresh clean-IP variants. (Earlier versions sampled random range addresses or arbitrary CDN edges; some were dead on 443 or answered 403 for a workers.dev SNI, so that approach was replaced.)
- **Country flag on config names + last-seen edge**: every config name can be prefixed with the flag of the Cloudflare data center that serves the connection (e.g. `🇩🇪 Romak-Nasiri`). The default `auto` mode derives the flag from `request.cf.colo` via a colo→country map generated from Cloudflare's public status feed; the admin can also switch flags off or pick a fixed country for the label only. The panel and the public status page show each user's last serving colo/country/flag and when they last connected. **Choosing an exit country is not possible on Cloudflare Workers (Free or otherwise)**: Cloudflare picks the edge from the visitor's network and its egress IPs belong to Cloudflare (public GeoIP usually lists them as US) — the flag/selector here is a label, not an exit-country switch.
- **Gaming (low-ping) mode**: a settings switch makes Clash/Mihomo and Sing-box outputs use an auto-fastest selection — Clash gets a `🎮 Romak-Gaming` url-test group re-testing every 60s (instead of 300s) with a 20ms tolerance (instead of 50) and `lazy: false`; Sing-box gets a `urltest` outbound (1m interval, 20ms tolerance) as the route final. Any user can also use a `?gaming=1` subscription link (listed in the config dialog) independent of the panel-wide switch. The panel includes a ping tester that measures the real WebSocket-handshake and HTTP round-trip from the admin browser to the serving Cloudflare edge (min/avg/jitter). Honest scope: online games mostly use UDP, which a Worker cannot relay (only TCP + DNS/DoH), so this mode cannot lower in-game ping — it selects the lowest-latency config automatically and shows the network floor to the edge.
- **Neutral public surface**: the landing page and login screen never mention proxy/VLESS/WebSocket; the full panel bundle is only sent to requests carrying a valid admin session cookie; `robots.txt` disallows everything and every HTML response carries `X-Robots-Tag: noindex, nofollow`.
- **QR codes** and a shareable **status page** (`/status/<token>`).
- **Persian RTL panel** with zero external requests (no CDN fonts/scripts) — loads instantly on restricted networks.
- **D1-friendly**: in-memory caches + batched traffic writes, no polling.
- **Hardened**: UUID auth required (no open proxy), private/loopback/metadata targets and port 25 blocked, login throttling, PBKDF2 password hashes, HMAC-signed session cookie, CSP headers.
- **Crash-proof & rate-limited**: global exception shield (returns clean responses instead of Cloudflare Error 1101), per-IP connection cap (90 new WS connections/min), 500 concurrent relays per isolate, 300 API requests/min per IP, and an optional worker-wide **daily traffic cap** in Settings.
- **No plain-text markers in the deployed script**: `npm run build` runs `scripts/obfuscate.mjs` (acorn AST pass) after bundling and replaces every string literal / template quasi with a call to a tiny decoder, so the uploaded worker source carries no readable protocol names, client names or panel copy. Runtime behaviour is unchanged (all 108 e2e + 36 UI checks run against the encoded bundle).

## Deploy

### Dashboard (no tooling)

1. Create a D1 database: **Storage & Databases → D1**.
2. Create a Worker, open **Edit code**, paste the contents of [`dist/worker.js`](dist/worker.js) (run `npm run build` first if you edited `src/`), **Deploy**.
3. **Settings → Bindings → Add → D1 Database**, variable name `DB`, pick the database, **Deploy**.
4. (Recommended) **Settings → Triggers → Cron Triggers → Add** and enter `0 */3 * * *` so the clean-IP scan also runs every 3 hours while nobody has the panel open. Without it, the scan still runs when the panel is opened and the last scan is older than 3 hours.
5. Open the worker URL, click **شروع**, set the admin password. Schema is created automatically.

### Wrangler CLI

```bash
npm install
npx wrangler login
npx wrangler d1 create romak-db      # put database_id into wrangler.toml
npm run deploy                        # builds dist/worker.js, then uploads it as-is (no_bundle = true)
```

Optional: `npx wrangler secret put ADMIN_PASSWORD` to preset the first password.

## Routes

| Path | Purpose |
|---|---|
| `/` | Neutral landing page (no proxy wording) |
| `/panel` | Simple login/setup screen; the full panel bundle is served only with a valid admin session |
| `/robots.txt` | `Disallow: /` for all crawlers |
| `/ws` (configurable) | VLESS-over-WebSocket endpoint |
| `/sub/<token>` | Subscription (`?format=clash`, `?format=singbox`) |
| `/status/<token>` | User status page |
| `/health` | Health check — returns only `{"ok":true}` |

## Why it stays under the radar

- Closed proxy: only valid, enabled UUIDs are relayed; anything else is closed immediately.
- SSRF/spam guards block private ranges, loopback, metadata IPs and port 25.
- Quotas, expiry and connection caps limit abuse; traffic accounting writes to D1 in batches (a few writes per session, not per request).
- Panel has no external dependencies and no background polling.
- Public surface is neutral: `/` is a generic "cloud service" page with no proxy/VLESS/Clash/WebSocket wording and no endpoint path, unauthenticated `/panel` returns only a minimal login form (the full panel source is never sent without a valid admin cookie), `robots.txt` disallows everything, and HTML responses carry `X-Robots-Tag: noindex, nofollow`.
- The deployed script itself carries no plain-text markers: the build step encodes all string literals behind a runtime decoder, so the uploaded worker no longer contains readable `VLESS` / `Clash` / `Sing-box` / `WebSocket` / panel copy.

**What was actually observed on a live account:** deploying the *plain-text* bundle returned Cloudflare `Error 1101` on every route (including `/health`) within ~10 seconds of upload — the first few requests were served by a warm isolate, then every new isolate failed before reaching user code (no `wrangler tail` events, nothing logged). Byte-identical bundles that differ only in carrying readable protocol markers either died or stayed up, e.g. a 9.8 kB namespace-wrapped `vless.js` build died while the same code plus/minus one literal stayed healthy. The string-encoded build of the full worker survived cold starts over 20+ minutes on the same account while serving every route, so the encoding step is now part of `npm run build`.

**On "not being detected" — honestly:** Romak can make the public face of the worker unremarkable (neutral landing, gated panel, noindex, no leaking headers or text). But Cloudflare *is* the platform: it can see traffic volumes, WebSocket connection patterns and egress destinations. No code running on Cloudflare can hide from Cloudflare. What actually lowers risk is private, moderate use, a custom domain and a non-default WS path.

No one can *guarantee* Cloudflare will never limit a proxy worker — fair-use rules apply to disproportionate proxy/VPN traffic. Keep usage private and reasonable: small user count, per-user quotas, don't publish subscription links.

**Platform quota errors** cannot be prevented by worker code: on the Free plan, Error 1027 appears after 100,000 requests/day and Error 1102 when one invocation exceeds 10 ms CPU. Romak keeps usage minimal, but for regular multi-user use the Workers Paid plan ($5/month, 30 s CPU per invocation) effectively removes this class of errors.

## Develop & test

```bash
npm install
npm run build      # bundle (esbuild) + encode string literals (acorn) -> dist/worker.js
npm run dev          # local dev server on http://127.0.0.1:8787
npm run test:e2e     # 108 end-to-end checks (run in another terminal while dev is running)
npm run test:ui      # 36 headless browser UI checks (Google Chrome or Edge; dev server must be running)
npm run check:layout # layout overflow check at 1280 / 768 / 390 px widths
```

The e2e suite needs real internet access (TCP to `example.com:80` and DoH). UI screenshots are written to `.shots/`. Delete `.wrangler/` to reset the local test database before re-running tests.

Source layout: `src/index.js` (router + `scheduled` cron handler), `src/vless.js` (relay), `src/store.js` (D1 + caches + batched accounting + last-seen presence), `src/api.js`, `src/auth.js`, `src/links.js`, `src/geo.js` (Cloudflare colo → country → flag map from Cloudflare's public status feed, Persian country names, flag setting), `src/cleanip.js` (clean-IP scanner: DoH discovery of real Cloudflare edges, official-range filter), `src/pages.js` (neutral landing, login gate, status, errors), `src/panel.html` (self-contained RTL panel), `src/qr-client.js` (QR generator injected at build time), `src/crypto.js`. Build tooling: `scripts/build.mjs` (bundle) and `scripts/obfuscate.mjs` (string-literal encoder, runs on the final bundle).

Note on the clean-IP scanner and a platform limit: every listed address is a real Cloudflare edge that answers TLS on 443 for the worker's SNI, but reachability from a specific ISP cannot be measured server-side — if one IP is slow on your network, try another `IP1…IP6` config or rerun the scan. Also, Workers cannot open TCP sockets to Cloudflare's own IPs, so Cloudflare-fronted destination sites (including `cp.cloudflare.com`) do not load through the tunnel; that is why the Clash health-check URL is set to `http://www.gstatic.com/generate_204`.

## Limitations

- UDP only for DNS (53/5353) via DoH (`cloudflare:sockets` constraint).
- VLESS + WS + TLS only.
- "Online now" is per-isolate and approximate.

## License

MIT
