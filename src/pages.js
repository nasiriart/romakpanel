// Small server-rendered pages: landing, status, error helpers.

import { escapeHtml } from "./crypto.js";
import { coloFlag, countryOfColo, countryNameFa } from "./geo.js";

export const LOGO_SVG = `<svg class="logo" viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#7c5cff"/></linearGradient></defs><rect width="48" height="48" rx="14" fill="url(#rg)"/><path d="M15 35.5V12.5h11.6c5 0 8.4 3.1 8.4 7.8 0 3.4-1.9 6-4.9 7.1l5.6 8.1h-6.6l-5.5-7.4h-3v7.4zm5.6-12.4h5.4c2.3 0 3.8-1.3 3.8-3.1s-1.5-3.1-3.8-3.1h-5.4z" fill="#fff"/></svg>`;

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#7c5cff"/></linearGradient></defs><rect width="48" height="48" rx="14" fill="url(#g)"/><path d="M15 35.5V12.5h11.6c5 0 8.4 3.1 8.4 7.8 0 3.4-1.9 6-4.9 7.1l5.6 8.1h-6.6l-5.5-7.4h-3v7.4zm5.6-12.4h5.4c2.3 0 3.8-1.3 3.8-3.1s-1.5-3.1-3.8-3.1h-5.4z" fill="#fff"/></svg>`
  );

const BASE_CSS = `
:root{--bg:#070b14;--card:#0e1526;--line:#1c2942;--text:#e8eefc;--muted:#8b9bb8;--a1:#22d3ee;--a2:#7c5cff;--ok:#34d399;--warn:#fbbf24;--bad:#f87171}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{min-height:100vh;background:radial-gradient(900px 520px at 85% -10%,rgba(124,92,255,.22),transparent 60%),radial-gradient(800px 480px at 0% 0%,rgba(34,211,238,.14),transparent 55%),var(--bg);color:var(--text);font-family:Vazirmatn,"Segoe UI",Tahoma,"Noto Sans Arabic",sans-serif;line-height:1.8;-webkit-font-smoothing:antialiased}
a{color:inherit}
.wrap{max-width:920px;margin:0 auto;padding:28px 18px 48px;position:relative;z-index:1}
.logo{width:48px;height:48px;display:block}
.nav{display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:12px;text-decoration:none}
.brand b{font-size:1.35rem;letter-spacing:.3px}
.brand small{display:block;color:var(--muted);font-size:.78rem;margin-top:-6px}
.pill{display:inline-flex;align-items:center;gap:7px;padding:6px 13px;border:1px solid var(--line);border-radius:999px;background:rgba(14,21,38,.7);font-size:.8rem;color:var(--muted);text-decoration:none}
.pill i{width:8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 12px var(--ok);display:inline-block}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:11px 20px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--text);font:inherit;font-size:.92rem;cursor:pointer;text-decoration:none;transition:.15s}
.btn:hover{border-color:#2c4268;transform:translateY(-1px)}
.btn.primary{background:linear-gradient(135deg,var(--a1),var(--a2));border-color:transparent;color:#04101c;font-weight:700}
.card{background:linear-gradient(180deg,rgba(18,27,48,.92),rgba(12,19,35,.92));border:1px solid var(--line);border-radius:20px;padding:22px}
.muted{color:var(--muted)}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;direction:ltr;unicode-bidi:embed}
.footer{margin-top:34px;text-align:center;color:var(--muted);font-size:.78rem}
.hero{padding:64px 0 28px;text-align:center}
.hero .logo{width:84px;height:84px;margin:0 auto 18px;filter:drop-shadow(0 12px 34px rgba(124,92,255,.45))}
.hero h1{font-size:clamp(2.2rem,6vw,3.4rem);margin:0;letter-spacing:1px;background:linear-gradient(120deg,#fff 20%,var(--a1) 60%,var(--a2));-webkit-background-clip:text;background-clip:text;color:transparent}
.hero p{color:var(--muted);max-width:560px;margin:12px auto 26px;font-size:1rem}
.hero .actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
.chips{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-top:30px}
.chip{padding:16px;border:1px solid var(--line);border-radius:16px;background:rgba(14,21,38,.6)}
.chip b{display:block;margin-bottom:4px}
.chip span{color:var(--muted);font-size:.82rem}
.badge{display:inline-flex;align-items:center;padding:3px 11px;border-radius:999px;font-size:.76rem;font-weight:700}
.badge.active{background:rgba(52,211,153,.14);color:#5eead4}
.badge.disabled{background:rgba(139,155,184,.16);color:#a9b7d0}
.badge.expired{background:rgba(251,191,36,.14);color:#fcd34d}
.badge.quota{background:rgba(248,113,113,.14);color:#fca5a5}
.bar{height:9px;border-radius:99px;background:#16223a;overflow:hidden;margin:10px 0 4px}
.bar>i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,var(--a1),var(--a2))}
.row{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.stat{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}
.stat>div{padding:14px;border:1px solid var(--line);border-radius:14px;background:rgba(7,11,20,.45)}
.stat b{display:block;font-size:1.15rem}
.stat span{color:var(--muted);font-size:.78rem}
.subbox{display:flex;gap:8px;align-items:center;margin-top:8px}
.subbox input{flex:1;min-width:0;background:#0a1120;border:1px solid var(--line);color:var(--text);border-radius:10px;padding:10px 12px;font-family:ui-monospace,Consolas,monospace;direction:ltr;font-size:.8rem}
pre{background:#0a1120;border:1px solid var(--line);border-radius:12px;padding:14px;overflow:auto;direction:ltr;text-align:left;font-size:.8rem;line-height:1.7}
code{font-family:ui-monospace,Consolas,monospace}
`;

function shell(title, body, extraHead = "") {
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="icon" href="${FAVICON}"><style>${BASE_CSS}</style>${extraHead}</head><body>${body}</body></html>`;
}

export function renderLanding({ initialized }) {
  // Neutral public page: it must not describe or advertise what runs behind
  // the login gate (no proxy/relay/VLESS wording, no endpoint paths).
  return shell(
    "Romak | سرویس ابری",
    `<div class="wrap">
      <nav class="nav">
        <a class="brand" href="/">${LOGO_SVG}<div><b>Romak</b><small>سرویس ابری</small></div></a>
        <span class="pill"><i></i>سرویس آنلاین</span>
      </nav>
      <header class="hero">
        ${LOGO_SVG}
        <h1>Romak</h1>
        <p>پلتفرم یکپارچه Romak برای مدیریت سرویس‌های ابری؛ سریع، سبک و پایدار. برای مدیریت حساب خود وارد پنل شوید.</p>
        <div class="actions">
          <a class="btn primary" href="/panel">${initialized ? "ورود به پنل" : "شروع"}</a>
        </div>
      </header>
      <section class="chips">
        <div class="chip"><b>⚡ عملکرد سریع</b><span>پاسخ‌دهی سریع و پایدار برای استفاده روزمره.</span></div>
        <div class="chip"><b>🌍 دسترسی گسترده</b><span>اتصال پایدار از نقاط مختلف شبکه.</span></div>
        <div class="chip"><b>📱 مدیریت آسان</b><span>پنل ساده و کاربردی برای مدیریت سرویس‌ها.</span></div>
        <div class="chip"><b>🛡️ امن و بهینه</b><span>مصرف بهینه منابع و محافظت از اطلاعات شما.</span></div>
      </section>
      <p class="footer">Romak v1.0.0</p>
    </div>`
  );
}

/** Minimal login / setup screen served to visitors without a valid session. */
export function renderGate({ initialized }) {
  const setup = !initialized;
  const formId = setup ? "setup-form" : "login-form";
  const inputCss =
    "width:100%;padding:11px 13px;border-radius:12px;border:1px solid var(--line);background:#0a1120;color:var(--text);font:inherit;font-size:.95rem";
  const fieldCss = "display:block;margin-bottom:12px;text-align:right";
  const labelCss = "display:block;font-size:.82rem;color:var(--muted);margin-bottom:6px";
  return shell(
    "Romak | ورود",
    `<div class="wrap" style="max-width:440px;padding-top:64px">
      <div class="card" style="text-align:center">
        <div style="display:flex;justify-content:center;margin-bottom:10px">${LOGO_SVG.replace('class="logo"', 'class="logo" style="width:60px;height:60px"')}</div>
        <h1 style="margin:0;font-size:1.5rem">Romak</h1>
        <p class="muted" style="margin:4px 0 18px">${setup ? "راه‌اندازی اولیه" : "ورود به پنل"}</p>
        <form id="${formId}" autocomplete="off">
          <label class="field" style="${fieldCss}"><span style="${labelCss}">${setup ? "رمز عبور جدید (حداقل ۸ کاراکتر)" : "رمز عبور"}</span><input type="password" name="password" required minlength="${setup ? 8 : 1}" autofocus autocomplete="${setup ? "new-password" : "current-password"}" style="${inputCss}"></label>
          ${setup ? `<label class="field" style="${fieldCss}"><span style="${labelCss}">تکرار رمز عبور</span><input type="password" name="confirm" required minlength="8" autocomplete="new-password" style="${inputCss}"></label>` : ""}
          <div id="auth-err" style="color:#fca5a5;font-size:.82rem;min-height:22px;margin-bottom:8px"></div>
          <button class="btn primary" type="submit" id="auth-btn" style="width:100%">${setup ? "ایجاد پنل" : "ورود"}</button>
        </form>
      </div>
      <p class="footer">Romak</p>
    </div>
    <script>
    (function(){
      var form=document.getElementById("${formId}");
      form.addEventListener("submit",async function(e){
        e.preventDefault();
        var err=document.getElementById("auth-err"); err.textContent="";
        var fd=new FormData(form);
        var pw=String(fd.get("password")||"");
        ${setup ? 'if(String(fd.get("confirm")||"")!==pw){err.textContent="رمزهای عبور یکسان نیستند";return;}' : ""}
        var btn=document.getElementById("auth-btn"); btn.disabled=true;
        try{
          var res=await fetch("${setup ? "/api/setup" : "/api/login"}",{method:"POST",headers:{"content-type":"application/json"},credentials:"same-origin",body:JSON.stringify({password:pw})});
          var data=null; try{data=await res.json();}catch(_){}
          if(!res.ok){ err.textContent=(data&&data.error)||("خطا ("+res.status+")"); btn.disabled=false; return; }
          location.reload();
        }catch(_){ err.textContent="خطا در اتصال به سرور"; btn.disabled=false; }
      });
    })();
    </script>`
  );
}

export function statusLabel(status) {
  return { active: "فعال", disabled: "غیرفعال", expired: "منقضی شده", quota: "اتمام حجم" }[status] || status;
}

export function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2)} ${units[i]}`;
}

function fmtAgo(ts) {
  const diff = Math.max(0, Date.now() - Number(ts || 0));
  const m = Math.floor(diff / 60000);
  if (m < 1) return "همین حالا";
  if (m < 60) return `${m} دقیقه پیش`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ساعت پیش`;
  return `${Math.floor(h / 24)} روز پیش`;
}

export function renderStatus({ user, status, subUrl }) {
  const used = Number(user.used_bytes) || 0;
  const limit = Number(user.data_limit) || 0;
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const lastColo = String(user.last_colo || "").toUpperCase();
  const lastCc = countryOfColo(lastColo);
  const lastSeen = Number(user.last_seen) || 0;
  const geoStat =
    lastColo || lastSeen
      ? `<div><span>آخرین اتصال از</span><b>${
          lastColo ? `${coloFlag(lastColo)} ${escapeHtml(countryNameFa(lastCc) || lastColo)}${lastCc ? ` (${escapeHtml(lastColo)})` : ""}` : "—"
        }</b>${lastSeen ? `<span style="display:block;font-size:.72rem">${escapeHtml(fmtAgo(lastSeen))}</span>` : ""}</div>`
      : "";
  const exp =
    user.duration_days > 0
      ? user.start_on_first
        ? user.first_used
          ? new Date(user.first_used + user.duration_days * 86400000).toLocaleDateString("fa-IR")
          : "پس از اولین اتصال"
        : new Date(user.created_at + user.duration_days * 86400000).toLocaleDateString("fa-IR")
      : "نامحدود";
  return shell(
    `${user.name} | وضعیت سرویس Romak`,
    `<div class="wrap" style="max-width:640px">
      <nav class="nav"><a class="brand" href="/">${LOGO_SVG}<div><b>Romak</b><small>وضعیت سرویس</small></div></a></nav>
      <div class="card" style="margin-top:26px">
        <div class="row"><h2 style="margin:0">${escapeHtml(user.name)}</h2><span class="badge ${status}">${statusLabel(status)}</span></div>
        <p class="muted" style="margin:6px 0 0">اطلاعات مصرف و اعتبار سرویس شما</p>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="row muted" style="font-size:.82rem">
          <span>مصرف‌شده: ${fmtBytes(used)}</span>
          <span>${limit > 0 ? `از ${fmtBytes(limit)} (${pct}٪)` : "حجم نامحدود"}</span>
        </div>
        <div class="stat">
          <div><span>اعتبار زمانی</span><b>${exp}</b></div>
          <div><span>مدت سرویس</span><b>${user.duration_days > 0 ? `${user.duration_days} روز` : "نامحدود"}</b></div>
          <div><span>باقی‌مانده حجم</span><b>${limit > 0 ? fmtBytes(Math.max(0, limit - used)) : "نامحدود"}</b></div>
          ${geoStat}
        </div>
        <div class="muted" style="font-size:.85rem;margin-top:6px">لینک سرویس (در برنامه خود Import کنید):</div>
        <div class="subbox"><input id="sub" class="mono" readonly value="${escapeHtml(subUrl)}"><button class="btn primary" id="copy">کپی</button></div>
      </div>
      <p class="footer">Romak · <a href="/panel" style="color:var(--muted)">مدیریت</a></p>
    </div>
    <script>
      document.getElementById("copy").onclick=function(){var i=document.getElementById("sub"),b=this;function d(){b.textContent="کپی شد";setTimeout(function(){b.textContent="کپی";},1200)}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(i.value).then(d).catch(function(){i.select();document.execCommand("copy");d()})}else{i.select();document.execCommand("copy");d()}};
    </script>`
  );
}

export function renderNotFound() {
  return shell(
    "پیدا نشد | Romak",
    `<div class="wrap" style="text-align:center;padding-top:90px">${LOGO_SVG.replace('class="logo"', 'class="logo" style="margin:0 auto 16px"')}<h2>صفحه مورد نظر پیدا نشد</h2><p class="muted">آدرس را بررسی کنید یا به صفحه اصلی برگردید.</p><a class="btn primary" href="/">صفحه اصلی</a></div>`
  );
}

export function renderError() {
  return shell(
    "خطای موقت | Romak",
    `<div class="wrap" style="text-align:center;padding-top:90px">${LOGO_SVG.replace('class="logo"', 'class="logo" style="margin:0 auto 16px"')}<h2>خطای موقت در سرور</h2><p class="muted">مشکلی پیش آمد؛ لطفاً چند لحظه بعد دوباره تلاش کنید.</p><a class="btn primary" href="/">تلاش دوباره</a></div>`
  );
}

export function renderDbError() {
  return shell(
    "پیکربندی ناقص | Romak",
    `<div class="wrap" style="max-width:760px">
      <nav class="nav"><a class="brand" href="/">${LOGO_SVG}<div><b>Romak</b><small>پیکربندی ناقص</small></div></a></nav>
      <div class="card" style="margin-top:26px">
        <h2 style="margin-top:0">دیتابیس D1 متصل نیست</h2>
        <p class="muted">برای کار کردن Romak باید یک دیتابیس D1 بسازید و آن را با نام <code>DB</code> به ورکر وصل کنید. جدول‌ها در اولین اجرا خودکار ساخته می‌شوند.</p>
        <p><b>روش ۱ — داشبورد Cloudflare:</b></p>
        <pre>Storage &amp; Databases → D1 SQL Database → Create
سپس: Workers &amp; Pages → romak → Settings → Bindings → Add → D1 Database
Variable name: DB   →   دیتابیس ساخته‌شده را انتخاب و Deploy کنید</pre>
        <p><b>روش ۲ — Wrangler CLI:</b></p>
        <pre>npx wrangler d1 create romak-db
# database_id چاپ‌شده را در wrangler.toml جای‌گذاری کنید
npm run deploy</pre>
      </div>
    </div>`
  );
}

export function renderSubError(message) {
  return new Response(message, { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}

export { FAVICON };
