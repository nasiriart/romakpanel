// Layout sanity checks (horizontal overflow, overlapping, contrast-ish) in real Chrome.
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";

const BASE = "http://127.0.0.1:8787";
const PASSWORD = "TestPass-Romak-1";
const exe = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((p) => existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true });

async function checkOverflow(page, label) {
  const res = await page.evaluate(() => {
    const vw = window.innerWidth;
    const docOverflow = document.documentElement.scrollWidth - vw;
    const offenders = [];
    for (const el of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.position === "fixed") continue;
      // skip elements inside intentional horizontal scrollers
      if (el.closest(".table-wrap, .seg, .ep-uri, pre.code, .modal")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      if (r.right > vw + 1 || r.left < -1) {
        offenders.push(`${el.tagName}.${el.className}`.slice(0, 60) + ` [${Math.round(r.left)}..${Math.round(r.right)}]`);
      }
    }
    return { vw, docOverflow, offenders: offenders.slice(0, 8), bodyBg: getComputedStyle(document.body).backgroundColor, font: getComputedStyle(document.body).fontFamily.slice(0, 40) };
  });
  console.log(label, JSON.stringify(res));
  return res;
}

const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "fa-IR" });
const page = await ctx.newPage();
await page.goto(BASE + "/panel", { waitUntil: "networkidle" });
await page.fill('#login-form input[name="password"]', PASSWORD);
await page.click("#auth-btn");
await page.waitForSelector(".topbar .tabs", { timeout: 20000 });
await page.waitForTimeout(500);
await checkOverflow(page, "dashboard@1280");

// open config modal for first user with a کانفیگ button
const firstCfg = page.locator('[data-act="cfg-user"]').first();
if (await firstCfg.count()) {
  await firstCfg.click();
  await page.waitForSelector(".dialog .seg", { timeout: 15000 });
  await page.waitForTimeout(300);
  await checkOverflow(page, "config-modal@1280");
  // modal fits vertically / has internal scroll
  const modal = await page.evaluate(() => {
    const d = document.querySelector(".dialog");
    const r = d.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), vh: window.innerHeight };
  });
  console.log("config dialog box", JSON.stringify(modal));
  await page.keyboard.press("Escape");
} else {
  console.log("no existing user for config modal check");
}

for (const w of [390, 768]) {
  await page.setViewportSize({ width: w, height: 844 });
  await page.waitForTimeout(400);
  await checkOverflow(page, `users@${w}`);
  await page.click('[data-act="tab"][data-tab="settings"]').catch(() => {});
  await page.waitForTimeout(400);
  await checkOverflow(page, `settings@${w}`);
  await page.click('[data-act="tab"][data-tab="users"]').catch(() => {});
  await page.waitForTimeout(300);
}
// landing & status pages
for (const path of ["/", "/panel"]) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + path, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  await checkOverflow(page, `${path}@390`);
}
await browser.close();
