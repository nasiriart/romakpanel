// Browser UI smoke test against the local dev server (uses installed Chrome).
// Usage: node scripts/test-ui.mjs
import { chromium } from "playwright-core";
import { mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const BASE = process.env.ROMAK_TEST_BASE || "http://127.0.0.1:8787";
const PASSWORD = "TestPass-Romak-1";
const shotDir = resolve(process.cwd(), ".shots");
mkdirSync(shotDir, { recursive: true });

const chromeCandidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);
const executablePath = chromeCandidates.find((p) => existsSync(p));
if (!executablePath) throw new Error("No Chrome/Edge found; set CHROME_PATH");

const browser = await chromium.launch({ executablePath, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "fa-IR" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const text = m.text();
  // Deliberate 401 from the wrong-password check is expected; ignore it.
  if (text.includes("status of 401")) return;
  errors.push("console: " + text);
});
page.on("requestfailed", (r) => errors.push("requestfailed: " + r.url() + " " + (r.failure()?.errorText || "")));

let passed = 0;
function ok(cond, name, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    console.error(`  ✗ ${name} ${extra}`);
    throw new Error("UI check failed: " + name);
  }
}

try {
  console.log("— Landing & login —");
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  ok((await page.title()).includes("Romak"), "landing title");
  ok(await page.locator("a.btn.primary").isVisible(), "landing CTA visible");
  await page.screenshot({ path: resolve(shotDir, "01-landing.png"), fullPage: true });

  // Normalize settings through the API so the run is deterministic: auto-scan
  // off and the three default clean IPs (an earlier auto-scan may have
  // replaced them).
  {
    const lr = await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
    const ck = (lr.headers.getSetCookie?.() || [])[0]?.split(";")[0] || "";
    await fetch(BASE + "/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json", "x-romak": "1", cookie: ck },
      body: JSON.stringify({ auto_clean_ips: 0, clean_ips: "104.16.132.229\n104.17.148.22\n172.64.146.211", clean_ips_scanned_at: 0, flag_mode: "auto", gaming_mode: 0 }),
    });
  }

  await page.goto(BASE + "/panel", { waitUntil: "networkidle" });
  await page.waitForSelector("#login-form, #setup-form", { timeout: 10000 });
  ok(await page.locator("#login-form").count() === 1, "login form shown for initialized panel");
  {
    const gateHtml = await page.content();
    ok(
      !/پروکسی|VLESS|vless|Clash|Sing-box|WebSocket|__romakQR/i.test(gateHtml) && (await page.title()).includes("Romak"),
      "login gate exposes no proxy fingerprints"
    );
  }
  await page.screenshot({ path: resolve(shotDir, "02-login.png") });
  await page.fill('#login-form input[name="password"]', "wrong-pass");
  await page.click("#auth-btn");
  await page.waitForFunction(() => document.querySelector("#auth-err")?.textContent.trim().length > 0, null, { timeout: 15000 });
  ok((await page.textContent("#auth-err")).includes("اشتباه"), "wrong password shows error");
  await page.fill('#login-form input[name="password"]', PASSWORD);
  await page.click("#auth-btn");
  await page.waitForSelector(".topbar .tabs", { timeout: 20000 });
  ok(await page.locator(".stat").count() === 4, "dashboard shows 4 stat cards", String(await page.locator(".stat").count()));
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(shotDir, "03-dashboard.png"), fullPage: true });

  console.log("— Create user through the form —");
  await page.click('[data-act="add-user"]');
  await page.waitForSelector("#user-form", { timeout: 10000 });
  await page.fill('#user-form input[name="name"]', "UI-Test");
  await page.fill('#user-form input[name="gb"]', "5");
  await page.fill('#user-form input[name="days"]', "7");
  await page.check('#user-form input[name="sof"]');
  await page.fill('#user-form input[name="note"]', "ساخته‌شده با تست مرورگر");
  await page.screenshot({ path: resolve(shotDir, "04-user-modal.png") });
  await page.click('#user-form button[type="submit"]');
  // After creating, the config modal opens automatically.
  await page.waitForSelector(".dialog .seg", { timeout: 20000 });
  ok((await page.textContent(".dialog-head h3")).includes("UI-Test"), "config modal opens for new user");
  const epCount = await page.locator(".ep").count();
  ok(epCount >= 1, "VLESS endpoint cards rendered", String(epCount));
  ok((await page.locator(".ep-uri").first().textContent()).startsWith("vless://"), "first endpoint is a vless URI");
  await page.screenshot({ path: resolve(shotDir, "05-config-vless.png"), fullPage: true });

  // QR
  await page.click('[data-act="qr-ep"][data-idx="0"]');
  await page.waitForSelector(".qrbox svg", { timeout: 10000 });
  const qrBox = await page.locator(".qrbox svg").boundingBox();
  ok(qrBox && qrBox.width > 100, "QR svg rendered");
  await page.screenshot({ path: resolve(shotDir, "06-qr.png") });
  await page.click('#qr-root [data-act="close-qr"]');
  await page.waitForSelector("#qr-root .modal", { state: "detached", timeout: 5000 });

  // Tabs
  await page.click('[data-act="cfg-tab"][data-ct="clash"]');
  await page.waitForSelector("pre.code", { timeout: 5000 });
  ok((await page.textContent("pre.code")).includes("proxies:"), "clash tab shows YAML");
  await page.screenshot({ path: resolve(shotDir, "07-config-clash.png"), fullPage: true });
  await page.click('[data-act="cfg-tab"][data-ct="singbox"]');
  ok((await page.textContent("pre.code")).includes('"type": "vless"'), "sing-box tab shows JSON");
  await page.click('[data-act="cfg-tab"][data-ct="sub"]');
  await page.waitForSelector(".subrow2 .input", { timeout: 5000 });
  ok(await page.locator(".subrow2 .input").count() === 5, "subscription links tab shows 5 URLs");
  await page.screenshot({ path: resolve(shotDir, "08-config-sub.png"), fullPage: true });
  await page.click('[data-act="close-modal"]');
  await page.waitForSelector("#modal .modal", { state: "detached", timeout: 5000 });

  console.log("— Search, toggle, settings, guide —");
  await page.fill("#search", "UI-Test");
  await page.waitForTimeout(200);
  const rowCount = await page.locator("#users-body tr").count();
  ok(rowCount === 1 && (await page.textContent("#users-body")).includes("UI-Test"), "search filters users", String(rowCount));
  await page.fill("#search", "");
  await page.waitForTimeout(200);

  // toggle user using its row
  const row = page.locator("#users-body tr", { hasText: "UI-Test" }).first();
  await row.locator('[data-act="toggle-user"]').click();
  await page.waitForFunction(() => {
    const tr = [...document.querySelectorAll("#users-body tr")].find((r) => r.textContent.includes("UI-Test"));
    return tr && tr.textContent.includes("غیرفعال");
  }, null, { timeout: 15000 });
  ok(true, "toggle disables user in table");
  const row2 = page.locator("#users-body tr", { hasText: "UI-Test" }).first();
  await row2.locator('[data-act="toggle-user"]').click();
  await page.waitForFunction(() => {
    const tr = [...document.querySelectorAll("#users-body tr")].find((r) => r.textContent.includes("UI-Test"));
    return tr && tr.querySelector(".badge.active");
  }, null, { timeout: 15000 });
  ok(true, "toggle re-enables user in table");

  // settings tab
  await page.click('[data-act="tab"][data-tab="settings"]');
  await page.waitForSelector("#set-ips", { timeout: 5000 });
  const ipsBefore = await page.inputValue("#set-ips");
  ok(ipsBefore.includes("104.16.132.229"), "settings shows current clean IPs");
  ok((await page.inputValue("#set-daily")) === "0", "settings shows daily traffic cap field");
  ok((await page.locator("#set-auto").count()) === 1 && (await page.isChecked("#set-auto")) === false, "auto clean-IP toggle shown and off");
  {
    const autoLabel = await page.textContent('label:has(#set-auto)');
    const settingsText = await page.textContent(".settings-grid");
    ok(autoLabel.includes("۳ ساعت") && !/۱۲ ساعت/.test(settingsText), "auto clean-IP interval is 3 hours", autoLabel);
  }
  // flag mode: fixed country -> flag prefix on config names, then restore auto
  {
    ok((await page.inputValue("#set-flag")) === "auto", "flag mode select shown with auto default");
    const optCount = await page.locator("#set-flag option").count();
    ok(optCount > 200, "flag select lists countries", String(optCount));
    await page.selectOption("#set-flag", "DE");
    await page.click('[data-act="save-flag"]');
    await page.waitForTimeout(700);
    await page.click('[data-act="tab"][data-tab="users"]');
    await page.waitForSelector("#users-body tr", { timeout: 5000 });
    await page.locator("#users-body tr", { hasText: "UI-Test" }).first().locator('[data-act="cfg-user"]').click();
    await page.waitForSelector(".dialog .ep-name", { timeout: 20000 });
    const flaggedName = await page.textContent(".dialog .ep-name");
    ok(flaggedName.includes("🇩🇪 Romak-UI-Test"), "flag country prefixes config names", flaggedName);
    await page.click('[data-act="close-modal"]');
    await page.waitForSelector("#modal .modal", { state: "detached", timeout: 5000 });
    await page.click('[data-act="tab"][data-tab="settings"]');
    await page.waitForSelector("#set-flag", { timeout: 5000 });
    ok((await page.inputValue("#set-flag")) === "DE", "saved flag mode persists in settings");
    await page.selectOption("#set-flag", "auto");
    await page.click('[data-act="save-flag"]');
    await page.waitForTimeout(700);
    ok((await page.inputValue("#set-flag")) === "auto", "flag mode restored to auto");
  }
  // gaming (low-ping) mode: ping tool + auto-fastest groups in Clash/Sing-box
  {
    ok((await page.locator("#set-gaming").count()) === 1 && (await page.isChecked("#set-gaming")) === false, "gaming mode toggle shown and off");
    await page.click('[data-act="ping-test"]');
    await page.waitForFunction(() => /میلی‌ثانیه/.test(document.querySelector("#ping-res")?.textContent || ""), null, { timeout: 30000 });
    const pingText = await page.textContent("#ping-res");
    ok(/WebSocket/.test(pingText) && /HTTP/.test(pingText), "ping test shows websocket + http latency", pingText);
    await page.check("#set-gaming");
    await page.waitForTimeout(800);
    await page.click('[data-act="tab"][data-tab="users"]');
    await page.waitForSelector("#users-body tr", { timeout: 5000 });
    await page.locator("#users-body tr", { hasText: "UI-Test" }).first().locator('[data-act="cfg-user"]').click();
    await page.waitForSelector(".dialog .seg", { timeout: 20000 });
    await page.click('[data-act="cfg-tab"][data-ct="clash"]');
    await page.waitForSelector("pre.code", { timeout: 5000 });
    const clashGaming = await page.textContent("pre.code");
    ok(clashGaming.includes("Romak-Gaming") && clashGaming.includes("interval: 60") && clashGaming.includes("tolerance: 20"), "gaming mode adds auto-fastest group to clash output");
    await page.click('[data-act="cfg-tab"][data-ct="singbox"]');
    await page.waitForSelector("pre.code", { timeout: 5000 });
    ok((await page.textContent("pre.code")).includes('"urltest"'), "gaming mode adds urltest outbound to sing-box output");
    await page.click('[data-act="cfg-tab"][data-ct="sub"]');
    await page.waitForSelector(".subrow2 .input", { timeout: 5000 });
    const subVals = await page.locator(".subrow2 .input").evaluateAll((els) => els.map((e) => e.value));
    ok(subVals.length === 5 && subVals.some((v) => v.endsWith("?gaming=1")), "subscription tab includes gaming link", subVals.join(" | "));
    await page.click('[data-act="close-modal"]');
    await page.waitForSelector("#modal .modal", { state: "detached", timeout: 5000 });
    await page.click('[data-act="tab"][data-tab="settings"]');
    await page.waitForSelector("#set-gaming", { timeout: 5000 });
    ok((await page.isChecked("#set-gaming")) === true, "gaming toggle persists in settings");
    await page.uncheck("#set-gaming");
    await page.waitForTimeout(800);
    ok((await page.isChecked("#set-gaming")) === false, "gaming mode restored off");
  }
  await page.fill("#set-daily", "25");
  await page.click('[data-act="save-daily"]');
  await page.waitForTimeout(700);
  const dailySaved = await page.inputValue("#set-daily");
  await page.fill("#set-daily", "0");
  await page.click('[data-act="save-daily"]');
  await page.waitForTimeout(700);
  ok(dailySaved === "25", "daily traffic cap can be saved");

  // Automatic clean-IP scan: new IPs replace the old list.
  await page.click('[data-act="scan-ips"]');
  await page.waitForSelector(".scan-res span", { timeout: 60000 });
  const scanChips = await page.locator(".scan-res span").count();
  const scannedText = await page.inputValue("#set-ips");
  const scannedList = scannedText.split("\n").filter(Boolean);
  ok(scanChips === 6 && scannedList.length === 6 && !scannedText.includes("104.16.132.229"), "auto scan replaces clean IPs", scannedText);
  await page.screenshot({ path: resolve(shotDir, "09-settings.png"), fullPage: true });
  // restore defaults for later runs
  await page.fill("#set-ips", "104.16.132.229\n104.17.148.22\n172.64.146.211");
  await page.click('[data-act="save-ips"]');
  await page.waitForTimeout(700);

  // guide tab
  await page.click('[data-act="tab"][data-tab="guide"]');
  await page.waitForSelector(".guide .step", { timeout: 5000 });
  ok(await page.locator(".guide .step").count() === 4, "guide shows 4 steps");
  await page.screenshot({ path: resolve(shotDir, "10-guide.png"), fullPage: true });

  // back to users, open config for existing user and delete UI-Test
  await page.click('[data-act="tab"][data-tab="users"]');
  await page.waitForSelector("#users-body tr", { timeout: 5000 });
  const delRow = page.locator("#users-body tr", { hasText: "UI-Test" }).first();
  page.once("dialog", (d) => d.accept());
  await delRow.locator('[data-act="del-user"]').click();
  await page.waitForFunction(() => !document.querySelector("#users-body").textContent.includes("UI-Test"), null, { timeout: 15000 });
  ok(true, "delete user removes row");

  // mobile viewport screenshot
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(shotDir, "11-mobile.png"), fullPage: true });

  if (errors.length) {
    console.error("Browser errors:\n" + errors.join("\n"));
    throw new Error(`browser reported ${errors.length} error(s)`);
  }
  console.log(`\nAll ${passed} UI checks passed, no console errors. Screenshots in .shots/`);
} finally {
  await browser.close();
}
