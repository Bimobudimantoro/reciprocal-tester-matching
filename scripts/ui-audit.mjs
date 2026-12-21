// Presentation audit: real browser screenshots at 360, 390, 1440, 1920 widths,
// overflow, console errors, touch targets, focus visibility, raw JSON open, and
// design invariants. Uses the controlled testnet key only for a normal browser
// session; no paid contract actions are invoked here (connect + free reads).
import { writeFile, mkdir } from "fs/promises";
import path from "node:path";

const PW = process.env.PLAYWRIGHT_MODULE || "/tmp/opencode/browser-test/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const BASE = process.env.E2E_BASE || "http://127.0.0.1:8787";
const KEY = process.env.T3N_API_KEY_SPIKE;
if (!KEY) throw new Error("missing T3N_API_KEY_SPIKE");
const SHOTS = "evidence/screenshots";
await mkdir(SHOTS, { recursive: true });

const viewports = {
  mobile360: { width: 360, height: 800 },
  mobile390: { width: 390, height: 844 },
  desktop1440: { width: 1440, height: 900 },
  desktop1920: { width: 1920, height: 1080 },
};
const vpNames = Object.keys(viewports);
const desktop = viewports.desktop1440;
const out = {
  stamp_start: new Date().toISOString(),
  base_url: BASE,
  viewports,
  screenshots: [],
  measurements: {},
  raw_json: {},
  console_errors: [],
  checks: {},
};
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: desktop });
page.on("console", (m) => {
  if (m.type() === "error" && !/favicon/i.test(m.text())) out.console_errors.push({ kind: "console", text: m.text().slice(0, 240) });
});
page.on("pageerror", (e) => out.console_errors.push({ kind: "pageerror", text: String(e).slice(0, 240) }));

const q = (testid) => page.locator(`[data-testid="${testid}"]`);
async function overflow() {
  return await page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    const sw = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);
    const iw = window.innerWidth;
    return { scrollWidth: sw, innerWidth: iw, overflowPx: Math.max(0, sw - iw) };
  });
}
async function visibleButtons() {
  return await page.evaluate(() => {
    const all = [...document.querySelectorAll("button")].filter((b) => {
      const r = b.getBoundingClientRect();
      const s = getComputedStyle(b);
      return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none";
    });
    const heights = all.map((b) => Number(b.getBoundingClientRect().height.toFixed(1)));
    return { count: all.length, minHeight: heights.length ? Math.min(...heights) : null, below44: heights.filter((h) => h < 44).length };
  });
}
async function shot(name, target) {
  const file = path.join(SHOTS, `${name}.png`);
  if (target === "page") await page.screenshot({ path: file, fullPage: true });
  else if (target) await page.locator(target).screenshot({ path: file });
  else await page.screenshot({ path: file });
  out.screenshots.push(file);
}
async function measure(label) {
  const ov = await overflow();
  const btns = await visibleButtons();
  const stamps = await page.locator(".stamp:not(.hidden)").allTextContents();
  out.measurements[label] = { ...ov, buttons: btns, visible_stamps: stamps.map((s) => s.trim()) };
  return out.measurements[label];
}
async function designChecks() {
  return await page.evaluate(() => {
    const files = [...document.querySelectorAll(".tester-file")];
    const seal = document.querySelector(".seal-watermark");
    const visual = document.querySelector(".hero-visual");
    let sealWithin = null;
    let sealTextClear = null;
    let sealTextInside = null;
    if (seal && visual) {
      const s = seal.getBoundingClientRect();
      const v = visual.getBoundingClientRect();
      sealWithin = s.left >= v.left - 1 && s.right <= v.right + 1 && s.top >= v.top - 1 && s.bottom <= v.bottom + 1;
      const textRects = [...seal.querySelectorAll("text")].map((t) => t.getBoundingClientRect());
      const blockerRects = [...document.querySelectorAll(".tester-file, .lock-box")].map((b) => b.getBoundingClientRect());
      const overlaps = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
      sealTextClear = textRects.length >= 2 && textRects.every((r) => blockerRects.every((b) => !overlaps(r, b)));
      sealTextInside = textRects.every((r) => r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1);
    }
    return {
      tester_files: files.length,
      redaction_bars: document.querySelectorAll(".redact").length,
      reciprocal_arrow_svg: Boolean(document.querySelector(".reciprocal-svg")),
      seal_present: Boolean(seal),
      seal_within_visual: sealWithin,
      seal_text_clear_of_files: sealTextClear,
      seal_text_inside_visual: sealTextInside,
      dossier_labels: [...document.querySelectorAll(".dossier-strip .meta-label")].map((e) => e.textContent.trim()),
      hero_headline: document.querySelector("#hero-title")?.textContent?.trim().replace(/\s+/g, " ") || "",
    };
  });
}
async function rawJsonState() {
  return await page.evaluate(() => {
    const details = document.querySelector("#dashboard details");
    const pre = details?.querySelector("pre");
    if (!details || !pre) return { present: false, open: false };
    const r = pre.getBoundingClientRect();
    const doc = document.documentElement;
    const sw = Math.max(doc.scrollWidth, document.body?.scrollWidth || 0);
    return {
      present: true,
      open: details.open === true,
      pre_visible: r.width > 1 && r.height > 1,
      pre_text_length: pre.textContent.length,
      pre_scroll_overflow_px: Math.max(0, pre.scrollWidth - pre.clientWidth),
      page_overflow_px: Math.max(0, sw - window.innerWidth),
    };
  });
}
const heroOk = (d) => d && d.tester_files === 2 && d.redaction_bars >= 4 && d.reciprocal_arrow_svg === true && d.seal_present === true && d.seal_within_visual === true && d.seal_text_clear_of_files === true && d.seal_text_inside_visual === true;

try {
  // 1. Landing (unconnected) at all 4 viewports.
  out.checks.landing_designs = {};
  for (const name of vpNames) {
    await page.setViewportSize(viewports[name]);
    await page.goto(BASE + "/", { waitUntil: "load" });
    await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 30000 });
    await page.waitForTimeout(150);
    out.checks.landing_designs[name] = await designChecks();
    await measure(`landing_${name}`);
    await shot(`landing-${name}`, "page");
  }
  out.checks.landing_design = out.checks.landing_designs.desktop1440;
  out.checks.landing_design_mobile = out.checks.landing_designs.mobile390;

  // Focus visibility check via keyboard Tab from top of document at desktop.
  await page.setViewportSize(desktop);
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.evaluate(() => { document.body.focus(); window.scrollTo(0, 0); });
  await page.keyboard.press("Tab");
  out.checks.focus_visible = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return { ok: false, tag: null };
    const s = getComputedStyle(el);
    return { ok: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2, tag: el.tagName, outline: `${s.outlineWidth} ${s.outlineStyle} ${s.outlineColor}` };
  });

  // 2. Connect controlled DID once at desktop; free reads only after this.
  await q("key-input").fill(KEY);
  await q("btn-connect").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="auth-status"]')?.textContent?.includes("Connected as"), null, { timeout: 120000 });
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="btn-matches"]');
    return b && !b.disabled;
  }, null, { timeout: 120000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 30000 });
  out.checks.key_input_cleared = (await q("key-input").inputValue()) === "";

  // 3. Profile form, dashboard, raw JSON open, and match state at all 4 viewports.
  out.checks.raw_json_open = {};
  for (const name of vpNames) {
    await page.setViewportSize(viewports[name]);
    await page.waitForTimeout(150);
    // Form
    await page.locator("#profile-card").scrollIntoViewIfNeeded();
    await measure(`profile_${name}`);
    await shot(`profile-${name}`, "#profile-card");
    // Dashboard (closed raw JSON) then raw JSON open
    const details = page.locator("#dashboard details");
    await page.locator("#dashboard-card").scrollIntoViewIfNeeded();
    if (await details.evaluate((el) => el.open)) await details.locator("summary").click();
    await page.waitForTimeout(100);
    await measure(`dashboard_${name}`);
    await shot(`dashboard-${name}`, "#dashboard-card");
    if (!(await details.evaluate((el) => el.open))) await details.locator("summary").click();
    await page.waitForTimeout(100);
    const rj = await rawJsonState();
    out.raw_json[name] = rj;
    await measure(`dashboard_rawjson_${name}`);
    out.checks.raw_json_open[name] = rj.present === true && rj.open === true && rj.pre_visible === true && rj.pre_text_length > 500 && rj.page_overflow_px === 0;
    await shot(`dashboard-rawjson-${name}`, "#dashboard-card");
  }

  // 4. Match state at all 4 viewports (free my_matches read).
  await page.setViewportSize(desktop);
  await page.waitForTimeout(100);
  const c0 = await page.evaluate(() => (window.__appEvents || []).length);
  await q("btn-matches").click();
  await page.waitForFunction((n) => (window.__appEvents || []).slice(n).some((e) => e.fn === "my_matches"), c0, { timeout: 60000 });
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="btn-matches"]');
    return b && !b.disabled;
  }, null, { timeout: 60000 });
  await page.waitForSelector('[data-testid="match-card"]', { timeout: 30000 });
  for (const name of vpNames) {
    await page.setViewportSize(viewports[name]);
    await page.waitForTimeout(150);
    await page.locator("#matches-card").scrollIntoViewIfNeeded();
    await measure(`match_${name}`);
    await shot(`match-${name}`, "#matches-card");
  }
  out.checks.match_stamps = await page.locator('[data-testid="match-card"] .stamp').allTextContents();
  out.checks.match_design = await designChecks();

  // 5. Evaluate invariants across all viewports.
  const allowedStamps = new Set(["SEALED", "MATCHED", "CONSENT PENDING", "REVEALED", "ATTESTED", "REVOKED"]);
  const allStamps = Object.values(out.measurements).flatMap((m) => m.visible_stamps);
  out.checks.stamps_only_real_and_allowed = allStamps.every((s) => allowedStamps.has(s)) && out.checks.match_stamps.length > 0;
  out.checks.landing_no_stamps = vpNames.every((n) => out.measurements[`landing_${n}`].visible_stamps.length === 0);
  out.checks.zero_overflow = Object.entries(out.measurements).every(([, m]) => m.overflowPx === 0);
  out.checks.all_viewports_zero_overflow = vpNames.every((n) => ["landing", "profile", "dashboard", "dashboard_rawjson", "match"].every((k) => out.measurements[`${k}_${n}`]?.overflowPx === 0));
  out.checks.buttons_min_44 = Object.entries(out.measurements).every(([, m]) => m.buttons.below44 === 0);
  out.checks.all_viewports_buttons_min_44 = vpNames.every((n) => ["landing", "profile", "dashboard", "dashboard_rawjson", "match"].every((k) => out.measurements[`${k}_${n}`]?.buttons.below44 === 0));
  out.checks.no_console_errors = out.console_errors.length === 0;
  out.checks.hero_two_files_and_redaction = vpNames.every((n) => heroOk(out.checks.landing_designs[n]));
  out.checks.dossier_required_labels = ["CASE", "STATUS", "NETWORK", "CONTRACT", "EXTERNAL TESTERS"].every((l) => out.checks.landing_design.dossier_labels.includes(l));
  out.checks.raw_json_all_viewports = vpNames.every((n) => out.checks.raw_json_open[n] === true);
  out.checks.screenshot_count = out.screenshots.length === 20;
  out.checks.all_ok = out.checks.key_input_cleared === true && out.checks.stamps_only_real_and_allowed === true && out.checks.landing_no_stamps === true && out.checks.zero_overflow === true && out.checks.all_viewports_zero_overflow === true && out.checks.buttons_min_44 === true && out.checks.all_viewports_buttons_min_44 === true && out.checks.no_console_errors === true && out.checks.hero_two_files_and_redaction === true && out.checks.dossier_required_labels === true && out.checks.focus_visible?.ok === true && out.checks.raw_json_all_viewports === true && out.checks.screenshot_count === true;
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 400));
} finally {
  out.stamp_end = new Date().toISOString();
  await browser.close();
  await writeFile("evidence/ui-audit.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ written: "evidence/ui-audit.json", all_ok: out.checks.all_ok, screenshots: out.screenshots.length, console_errors: out.console_errors.length, overflows: Object.fromEntries(Object.entries(out.measurements).filter(([, v]) => v.overflowPx).map(([k, v]) => [k, v.overflowPx])), min_button_height: Math.min(...Object.values(out.measurements).map((m) => m.buttons.minHeight ?? 999)), raw_json: out.raw_json }));
  if (!out.checks.all_ok || out.fatal) process.exit(1);
}
