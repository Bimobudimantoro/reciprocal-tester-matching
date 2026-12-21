// Phase 2.3 glitch audit (no paid contract calls; SDK client is stubbed in-page
// for double-click guards, and the real proxy is used for connect/error paths).
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";

const PW = process.env.PLAYWRIGHT_MODULE || "/tmp/opencode/browser-test/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const KEY = process.env.T3N_API_KEY_SPIKE;
if (!KEY) throw new Error("missing T3N_API_KEY_SPIKE");
const PORT = 18825;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { stamp_start: new Date().toISOString(), base_url: BASE, checks: {}, measurements: {}, console_errors: [], fatal: null };
const check = (name, cond, detail = "") => {
  out.checks[name] = Boolean(cond);
  if (detail !== "") out.measurements[name] = typeof detail === "string" ? detail.slice(0, 400) : detail;
  if (!cond) console.error("FAIL", name, typeof detail === "string" ? detail.slice(0, 250) : "");
};
function spawnServer() {
  const env = { ...process.env, PORT: String(PORT), HOST: "127.0.0.1" };
  for (const k of ["T3N_API_KEY", "T3N_API_KEY_SPIKE", "AGENT_API_KEY"]) delete env[k];
  const log = { out: "", err: "" };
  const child = spawn(process.execPath, ["server.mjs"], { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => { log.out += String(d); });
  child.stderr.on("data", (d) => { log.err += String(d); });
  return { child, log };
}
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + "/healthz"); if (r.ok) return await r.text(); } catch {}
    await sleep(100);
  }
  throw new Error("server did not start");
}

let child, browser;
let mockPhase = false;
try {
  child = spawnServer();
  await waitHealth();
  const rawMain = await (await fetch(BASE + "/main.js")).text();
  const hook = `\nwindow.__glitch = { state, setBusy, connect, storeProfile, loadTesters, refreshMatches, checkMatch, matchAction, grantAgent, revokeAgent, loadDashboard, renderTesters, renderMatches, disconnect };\n`;
  const hookedMain = rawMain + hook;
  const evilKey = "0x" + "ab".repeat(32);
  browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() !== "error" || /favicon/i.test(m.text())) return;
    if (mockPhase && /Failed to load resource/.test(m.text())) return;
    out.console_errors.push({ kind: "console", text: m.text().slice(0, 200) });
  });
  page.on("pageerror", (e) => out.console_errors.push({ kind: "pageerror", text: String(e).slice(0, 200) }));
  await page.route("**/main.js", (route) => route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: hookedMain }));
  const getEvents = () => page.evaluate(() => (window.__appEvents || []).length);
  const waitEvent = async (fn, since, timeout = 8000) => {
    await page.waitForFunction(({ fn, since }) => (window.__appEvents || []).slice(since).some((e) => e.fn === fn), { fn, since }, { timeout });
  };
  const waitIdle = async () => page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="btn-matches"]');
    return !window.__glitch.state.busy && b && !b.disabled;
  }, null, { timeout: 15000 });

  // 1. Refresh mid-connecting.
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.route("**/t3n/**", async (route) => { await sleep(1500); try { await route.abort("timedout"); } catch {} });
  await page.fill('[data-testid="key-input"]', KEY);
  await page.click('[data-testid="btn-connect"]');
  await page.waitForFunction(() => (document.querySelector('[data-testid="auth-status"]')?.textContent || "").startsWith("Connecting"), null, { timeout: 5000 });
  const midState = await page.evaluate(() => ({ busy: window.__glitch.state.busy, connectDisabled: document.querySelector('[data-testid="btn-connect"]').disabled }));
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 15000 });
  const afterReload = await page.evaluate(() => ({
    busy: window.__glitch.state.busy,
    connectDisabled: document.querySelector('[data-testid="btn-connect"]').disabled,
    keyValue: document.querySelector('[data-testid="key-input"]').value,
    appHidden: document.querySelector("#app").classList.contains("hidden"),
    status: document.querySelector('[data-testid="auth-status"]').textContent,
  }));
  out.measurements.refresh_mid_connect = { midState, afterReload };
  check("refresh_mid_connecting.clean_reset", midState.busy === true && midState.connectDisabled === true && afterReload.busy === false && afterReload.connectDisabled === false && afterReload.keyValue === "" && afterReload.appHidden === true && afterReload.status === "", afterReload);
  await page.unroute("**/t3n/**");

  // 2. Double-click every paid button with stubbed SDK (no credits spent).
  await page.evaluate(() => document.getElementById("app").classList.remove("hidden"));
  await page.fill('[data-testid="demo-url"]', "https://example.invalid/demo");
  await page.fill('[data-testid="contact"]', "tester@example.invalid");
  await page.fill('[data-testid="passphrase"]', "testpass123");
  for (const id of ["feedback-tags", "skill-tags", "languages", "availability"]) await page.selectOption(`[data-testid="${id}"]`, { index: 0 });
  await page.evaluate(async () => {
    const t = window.__glitch;
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const pub = await crypto.subtle.exportKey("jwk", kp.publicKey);
    window.__calls = [];
    t.state.did = "did:t3n:selftest";
    t.state.version = "0.2.0";
    const match = { match_id: "did:t3n:self:did:t3n:peer", peer_did: "did:t3n:peer", peer_contact_public_key: JSON.stringify({ kty: "EC", crv: "P-256", x: pub.x, y: pub.y }), completed: false, both_consented: false, you_consented: false, peer_consented: false, you_attested: false, peer_attested: false, share_ready: false };
    t.state.matches = [match];
    t.state.testers = ["did:t3n:peer"];
    t.state.contactPlaintext = "tester@example.invalid";
    t.state.client = {
      getBalance: async () => ({ available: "1000000000" }),
      getMemberDelegation: async () => ({ grants: [] }),
      updateMemberDelegation: async () => { await new Promise((r) => setTimeout(r, 180)); return {}; },
      removeMemberDelegationGrants: async () => { await new Promise((r) => setTimeout(r, 180)); return {}; },
      executeAndDecode: async (req) => {
        window.__calls.push(req.function_name);
        await new Promise((r) => setTimeout(r, 180));
        const fn = req.function_name;
        if (fn === "my_matches") return { matches: window.__glitch.state.matches };
        if (fn === "list_testers") return { testers: window.__glitch.state.testers };
        if (fn === "match_check") return { matched: false };
        if (fn === "consent") return { both_consented: false };
        if (fn === "get_share") return { available: false };
        if (fn === "attest") return { completed: false, attestations: 1, completed_at: 0 };
        return {};
      },
    };
    t.renderTesters();
    t.renderMatches();
    document.getElementById("app").classList.remove("hidden");
  });
  const dbl = {};
  const cases = [
    ["btn-store", "store", '[data-testid="btn-store"]'],
    ["btn-check", "match_check", ".btn-check"],
    ["consent", "consent", '[data-action="consent"]'],
    ["share", "share_contact", '[data-action="share"]'],
    ["reveal", "get_share", '[data-action="reveal"]'],
    ["attest", "attest", '[data-action="attest"]'],
    ["btn-grant", "grant", '[data-testid="btn-grant"]'],
    ["btn-revoke", "revoke", '[data-testid="btn-revoke"]'],
  ];
  for (const [name, fn, sel] of cases) {
    const loc = page.locator(sel).first();
    await loc.scrollIntoViewIfNeeded();
    const mark = await getEvents();
    await loc.dblclick({ delay: 35 });
    await waitEvent(fn, mark, 15000);
    await waitIdle();
    const evs = await page.evaluate((m) => (window.__appEvents || []).slice(m), mark);
    dbl[name] = { fn, invocations: evs.filter((e) => e.fn === fn).length, ok: evs.filter((e) => e.fn === fn).every((e) => e.ok) };
  }
  out.measurements.double_click = dbl;
  check("double_click.all_paid_buttons_invoked_once", Object.values(dbl).length === 8 && Object.values(dbl).every((d) => d.invocations === 1 && d.ok === true), dbl);

  // 3. Browser back and forward.
  await page.goto(BASE + "/?view=second", { waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 15000 });
  await page.goBack({ waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 15000 });
  const backOk = await page.evaluate(() => ({ url: location.pathname + location.search, dashboard: Boolean(document.querySelector("#dashboard .ledger-grid")) }));
  await page.goForward({ waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 15000 });
  const fwdOk = await page.evaluate(() => ({ url: location.pathname + location.search, dashboard: Boolean(document.querySelector("#dashboard .ledger-grid")) }));
  check("back_forward.restores_pages", backOk.url === "/" && backOk.dashboard === true && fwdOk.url === "/?view=second" && fwdOk.dashboard === true, { backOk, fwdOk });

  // 4. Second tab: independent landing, no shared state corruption.
  const page2 = await ctx.newPage();
  const console2 = [];
  page2.on("pageerror", (e) => console2.push(String(e)));
  await page2.route("**/main.js", (route) => route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: hookedMain }));
  await page2.goto(BASE + "/", { waitUntil: "load" });
  await page2.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 15000 });
  const tab2 = await page2.evaluate(() => ({ nums: document.querySelectorAll('[data-testid="dash-num"]').length, key: document.querySelector('[data-testid="key-input"]').value, appHidden: document.querySelector("#app").classList.contains("hidden") }));
  check("second_tab.independent_clean", tab2.nums === 4 && tab2.key === "" && tab2.appHidden === true && console2.length === 0, tab2);
  await page2.close();

  // 5. Slow network: connecting state locks buttons, then completes honestly.
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.route("**/t3n/**", async (route) => { await sleep(2500); try { await route.continue(); } catch {} });
  await page.fill('[data-testid="key-input"]', KEY);
  await page.click('[data-testid="btn-connect"]');
  await page.waitForFunction(() => (document.querySelector('[data-testid="auth-status"]')?.textContent || "").startsWith("Connecting"), null, { timeout: 5000 });
  const slowMid = await page.evaluate(() => ({ busy: window.__glitch.state.busy, disabledButtons: [...document.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().height > 0).every((b) => b.disabled), keyClearedWhileBusy: document.querySelector('[data-testid="key-input"]').value === "" }));
  await page.waitForFunction(() => (document.querySelector('[data-testid="auth-status"]')?.textContent || "").startsWith("Connected as"), null, { timeout: 120000 });
  await waitIdle();
  const slowEnd = await page.evaluate(() => ({ busy: window.__glitch.state.busy, status: document.querySelector('[data-testid="auth-status"]').textContent.slice(0, 60) }));
  out.measurements.slow_network = { slowMid, slowEnd };
  check("slow_network.busy_locks_ui_then_connects", slowMid.busy === true && slowMid.disabledButtons === true && slowMid.keyClearedWhileBusy === true && slowEnd.busy === false && /^Connected as/.test(slowEnd.status), { slowMid, slowEnd });
  await page.unroute("**/t3n/**");

  // 6. Upstream timeout / network abort.
  mockPhase = true;
  await page.route("**/t3n/**", (route) => route.abort("timedout"));
  await page.fill('[data-testid="key-input"]', KEY);
  await page.click('[data-testid="btn-connect"]');
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="auth-status"]')?.textContent || "";
    const b = document.querySelector('[data-testid="btn-connect"]');
    return s.length > 0 && !s.startsWith("Connecting") && b && !b.disabled;
  }, null, { timeout: 30000 });
  const timeoutState = await page.evaluate(() => ({ status: document.querySelector('[data-testid="auth-status"]').textContent, key: document.querySelector('[data-testid="key-input"]').value, aria: document.querySelector('[data-testid="key-input"]').getAttribute("aria-invalid"), busy: window.__glitch.state.busy }));
  check("upstream_timeout.friendly_network_error", /Network unavailable/.test(timeoutState.status) && timeoutState.key === "" && timeoutState.aria === "true" && timeoutState.busy === false, timeoutState);
  await page.unroute("**/t3n/**");

  // 7. Dashboard load failure.
  await page.route("**/dashboard.json", (route) => route.fulfill({ status: 500, contentType: "text/plain", body: "boom" }));
  await page.evaluate(() => window.__glitch.loadDashboard());
  await page.waitForSelector("#dashboard .state-error", { timeout: 5000 });
  const dashFail = await page.evaluate(() => ({ text: document.querySelector("#dashboard").textContent, hasError: Boolean(document.querySelector("#dashboard .state-error")) }));
  check("dashboard_failure.honest_error_panel", dashFail.hasError === true && /Dashboard unavailable/.test(dashFail.text) && /500/.test(dashFail.text), dashFail.text.slice(0, 120));
  await page.unroute("**/dashboard.json");
  await page.evaluate(() => window.__glitch.loadDashboard());
  await page.waitForFunction(() => document.querySelector("#dashboard .ledger-grid"), null, { timeout: 5000 });

  // 8. Format-valid but unregistered key: friendly auth error, key cleared.
  await page.route("**/t3n/**", (route) => {
    const body = JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "unknown developer key" }, id: "1" });
    return route.fulfill({ status: 401, contentType: "application/json", body });
  });
  await page.fill('[data-testid="key-input"]', evilKey);
  await page.click('[data-testid="btn-connect"]');
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="auth-status"]')?.textContent || "";
    const b = document.querySelector('[data-testid="btn-connect"]');
    return s.length > 0 && !s.startsWith("Connecting") && b && !b.disabled;
  }, null, { timeout: 30000 });
  const unreg = await page.evaluate(() => ({
    status: document.querySelector('[data-testid="auth-status"]').textContent,
    key: document.querySelector('[data-testid="key-input"]').value,
    aria: document.querySelector('[data-testid="key-input"]').getAttribute("aria-invalid"),
    live: document.querySelector("#auth-live").textContent,
    busy: window.__glitch.state.busy,
    domHasKey: document.documentElement.outerHTML.includes("abababab"),
  }));
  check("unregistered_key.friendly_auth_error_cleared", /Authentication rejected/.test(unreg.status) && /unregistered/.test(unreg.status) && unreg.key === "" && unreg.aria === "true" && unreg.live === unreg.status && unreg.busy === false && unreg.domHasKey === false, { status: unreg.status.slice(0, 120), key: unreg.key, aria: unreg.aria, domHasKey: unreg.domHasKey });
  await page.unroute("**/t3n/**");

  check("console.no_unexpected_errors", out.console_errors.length === 0, out.console_errors);
  out.checks.all_ok = Object.keys(out.checks).filter((k) => k !== "all_ok").every((k) => out.checks[k] === true);
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 300));
} finally {
  try { if (browser) await browser.close(); } catch {}
  if (child) {
    try { child.child.kill("SIGTERM"); } catch {}
    await new Promise((r) => { child.child.once("exit", r); setTimeout(() => { try { child.child.kill("SIGKILL"); } catch {} r(); }, 1200); });
  }
  const serverLog = child ? child.log.out + child.log.err : "";
  check("server.no_logs", serverLog === "", { log_length: serverLog.length });
  out.checks.all_ok = Object.keys(out.checks).filter((k) => k !== "all_ok" && k !== "server.no_logs").every((k) => out.checks[k] === true) && out.checks["server.no_logs"] === true;
  out.stamp_end = new Date().toISOString();
  out.ok = !out.fatal && out.checks.all_ok === true;
  await writeFile("evidence/glitch-audit.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ written: "evidence/glitch-audit.json", ok: out.ok, checks: Object.keys(out.checks).length, failed: Object.entries(out.checks).filter(([, v]) => v !== true).map(([k]) => k), fatal: out.fatal || null }));
  if (!out.ok) process.exit(1);
}
