// Phase 2.3 XSS + error-scrub audit.
// Static: every HTML sink interpolation must be escaped or a constant/sanitized
// token; no eval/new Function/document.write/insertAdjacentHTML/outerHTML; all
// display/log paths use errText (which scrubs key material).
// Dynamic: real browser with a served (hooked) main.js exercises every innerHTML
// render path with hostile payloads, and a fake-key canary is checked across DOM,
// URL, storage, network payload, console, page errors and server logs. Canary
// value is generated at runtime and never written to evidence.
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PW = process.env.PLAYWRIGHT_MODULE || "/tmp/opencode/browser-test/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const PORT = 18824;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { stamp_start: new Date().toISOString(), base_url: BASE, checks: {}, measurements: {}, console_errors: [], fatal: null };
const check = (name, cond, detail = "") => {
  out.checks[name] = Boolean(cond);
  if (detail !== "") out.measurements[name] = typeof detail === "string" ? detail.slice(0, 500) : detail;
  if (!cond) console.error("FAIL", name, typeof detail === "string" ? detail.slice(0, 300) : "");
};

function rawReq(method, p, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
function spawnServer(port) {
  const env = { ...process.env, PORT: String(port), HOST: "127.0.0.1" };
  for (const k of ["T3N_API_KEY", "T3N_API_KEY_SPIKE", "AGENT_API_KEY"]) delete env[k];
  const log = { out: "", err: "" };
  const child = spawn(process.execPath, ["server.mjs"], { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => { log.out += String(d); });
  child.stderr.on("data", (d) => { log.err += String(d); });
  return { child, log };
}
async function waitHealth(port) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); if (r.ok) return await r.text(); } catch {}
    await sleep(100);
  }
  throw new Error("server did not start");
}
async function stop(child) {
  try { child.kill("SIGTERM"); } catch {}
  await new Promise((r) => { child.once("exit", r); setTimeout(() => { try { child.kill("SIGKILL"); } catch {} r(); }, 1200); });
}

// --- Static analysis of web/src/main.js ---
const src = await readFile("web/src/main.js", "utf8");
check("static.no_eval", !/\beval\s*\(/.test(src) && !/new Function\s*\(/.test(src));
check("static.no_document_write", !/document\.write\s*\(/.test(src));
check("static.no_outerHTML", !/\.outerHTML\s*=/.test(src));
check("static.no_insertAdjacentHTML", !/insertAdjacentHTML\s*\(/.test(src));
check("static.no_inline_style_sinks", !/innerHTML\s*=\s*[^`]*style\s*=/.test(src) && !/setAttribute\(\s*["']style["']/.test(src));
const sinkCount = (src.match(/\.innerHTML\s*=/g) || []).length;
out.measurements.static_innerHTML_sinks = sinkCount;
check("static.innerHTML_sink_count_expected", sinkCount === 13, `count=${sinkCount}`);

// Extract template interpolations per .innerHTML assignment (balanced scanner).
function scanInterps(text, outArr) {
  let i = 0;
  while (i < text.length) {
    if (text[i] === "$" && text[i + 1] === "{") {
      let j = i + 2, d = 1, q = null;
      while (j < text.length && d) {
        const c = text[j];
        if (q) { if (c === "\\") j++; else if (c === q) q = null; }
        else if (c === "'" || c === '"' || c === "`") q = c;
        else if (c === "{") d++;
        else if (c === "}") d--;
        j++;
      }
      const expr = text.slice(i + 2, j - 1).trim();
      outArr.push(expr);
      scanInterps(expr, outArr);
      i = j;
    } else i++;
  }
}
const innerHtmlExprs = [];
{
  let from = 0;
  while (true) {
    const m = src.indexOf(".innerHTML", from);
    if (m < 0) break;
    let i = src.indexOf("=", m) + 1;
    from = i;
    const start = i;
    let q = null, depth = 0;
    for (; i < src.length; i++) {
      const c = src[i];
      if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
      if (c === "'" || c === '"' || c === "`") { q = c; continue; }
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
      else if (c === ";" && depth === 0) break;
    }
    scanInterps(src.slice(start, i), innerHtmlExprs);
  }
}
const isSafeExpr = (expr) => {
  if (/\besc\s*\(/.test(expr)) return true;
  if (/^flag\s*\(/.test(expr)) return true;
  if (expr === "sid") return true;
  if (/^(self|hasPub|on|m\.share_ready|res\.peer_contact_public_key)\s*\?/.test(expr)) return true;
  if (/^(boxes|costRows|state\.testers|state\.matches)\.map\(/.test(expr)) return true;
  if (/^(kind|label|scope|action|actionLabel|sign|TENANT_DID\.slice\([^)]*\)|d\.slice\([^)]*\))$/.test(expr)) return true;
  if (/^(state\.testers\.length|ciphertext\.(slice\([^)]*\)|length)|r\.status|base|credits\([^)]*\))$/.test(expr)) return true;
  return false;
};
const unsafeExprs = innerHtmlExprs.filter((e) => !isSafeExpr(e)).map((e) => e.slice(0, 120));
out.measurements.html_interpolation_count = innerHtmlExprs.length;
out.measurements.static_unsafe_html_expressions = unsafeExprs;
check("static.no_unescaped_html_interpolation", innerHtmlExprs.length >= 50 && unsafeExprs.length === 0, JSON.stringify(unsafeExprs));

// --- Dynamic browser tests ---
let child;
let browser;
let canary = "";
let canaryChunks = [];
const hasCanary = (s) => typeof s === "string" && s.length > 0 && (s.includes(canary) || s.includes(canary.slice(2)) || canaryChunks.some((c) => s.includes(c)));
try {
  child = spawnServer(PORT);
  out.server_health = await waitHealth(PORT);
  const rawMain = await (await fetch(BASE + "/main.js")).text();
  const hook = "\nwindow.__xssTest = { state, renderTesters, renderCheckResult, renderMatches, loadDashboard, checkMatch, loadTesters, refreshMatches, errText, esc };\n";
  const hookedMain = rawMain + hook;
  canary = "0x" + Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  for (let i = 0; i + 8 <= 64; i += 8) { canaryChunks.push(canary.slice(2 + i, 2 + i + 8)); canaryChunks.push(canary.slice(2 + i, 2 + i + 8).toUpperCase()); }
  const XSS = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
  const XSS2 = '" onmouseover="window.__xss=9" data-x="<script>window.__xss=8</script>';
  const XSS3 = '<svg onload="window.__xss=7"></svg>';

  browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const logs = { console: [], pageerrors: [], requests: [] };
  page.on("console", (m) => logs.console.push(m.text()));
  page.on("pageerror", (e) => logs.pageerrors.push(String(e)));
  // Record request URLs and bodies to our server (payload scan).
  await page.route("**/*", async (route) => {
    const r = route.request();
    logs.requests.push({ url: r.url(), method: r.method(), body: r.postData() || "" });
    if (new URL(r.url()).pathname === "/main.js") {
      return route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: hookedMain });
    }
    return route.continue();
  });

  // 1. Dashboard render with hostile JSON values (escaped text only).
  const evilDash = {
    generated_at: XSS,
    contract_id: XSS2,
    contract_version: XSS3,
    map: XSS,
    traction: { external_verified_matches: XSS, external_completed_attestations: XSS3, external_active_agent_grants: XSS2, external_registered_testers: "<b>1</b>", note: XSS },
    internal_controlled: { did: XSS, excluded_from_traction: XSS2, verified_matches: XSS3, completed_attestations: XSS, role: XSS, note: XSS2 },
    cost_credits: { measured_summary: { store_profile: { avg_credits: XSS }, match_check_nonmatch: { credits: XSS2 }, deploy_v0_2_total: { credits: XSS3 } } },
    extra: XSS,
  };
  await page.route("**/dashboard.json", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(evilDash) }));
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector("#dashboard .ledger-grid"), null, { timeout: 15000 });
  const dashXss = await page.evaluate(() => {
    const root = document.querySelector("#dashboard");
    const bad = root.querySelectorAll("img, svg, script, b, iframe, object, embed").length;
    const attrs = [...root.querySelectorAll("*")].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length;
    return { bad_elements: bad, inline_handler_attrs: attrs, fired: window.__xss || 0, text_has_payload: root.textContent.includes("<img src=x"), dash_nums: document.querySelectorAll('[data-testid="dash-num"]').length };
  });
  check("dynamic.dashboard_xss_escaped", dashXss.bad_elements === 0 && dashXss.inline_handler_attrs === 0 && dashXss.fired === 0 && dashXss.text_has_payload === true && dashXss.dash_nums === 4, dashXss);
  await page.unroute("**/dashboard.json");

  // 2. Render paths with hostile strings, using exposed render functions.
  const hostile = await page.evaluate(({ XSS, XSS2, XSS3 }) => {
    const t = window.__xssTest;
    const res = {};
    const scan = (sel) => {
      const root = document.querySelector(sel);
      const bad = root.querySelectorAll("img, svg, script, b, iframe, object, embed").length;
      const attrs = [...root.querySelectorAll("*")].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length;
      return { bad_elements: bad, inline_handler_attrs: attrs, fired: window.__xss || 0, text: root.textContent };
    };
    t.state.did = "did:t3n:self";
    t.state.testers = [XSS, XSS2, "did:t3n:ok"];
    t.renderTesters();
    const tl = scan("#tester-list");
    res.testers_literal = tl.text.includes(XSS) && tl.text.includes(XSS2);
    res.testers_safe = tl.bad_elements === 0 && tl.inline_handler_attrs === 0 && tl.fired === 0 && res.testers_literal;
    res.tester_buttons = document.querySelectorAll("#tester-list .btn-check").length;
    res.tester_data_safe = [...document.querySelectorAll("#tester-list .btn-check")].every((b) => b.dataset.did.startsWith("did:t3n:") && !/[<>"]/.test(b.dataset.did));
    return res;
  }, { XSS, XSS2, XSS3 });
  check("dynamic.tester_list_xss_escaped", hostile.testers_safe && hostile.tester_buttons === 3, hostile);

  const hostile2 = await page.evaluate(({ XSS, XSS2, XSS3 }) => {
    const t = window.__xssTest;
    const res = { kinds: {} };
    const scan = (sel) => {
      const root = document.querySelector(sel);
      const bad = root.querySelectorAll("img, svg, script, b, iframe, object, embed").length;
      const attrs = [...root.querySelectorAll("*")].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length;
      return { bad, attrs, fired: window.__xss || 0, text: root.textContent };
    };
    const cases = [
      ["match", { result: { match_id: XSS, peer_did: XSS2, peer_contact_public_key: XSS3 } }],
      ["cooldown", { error: "cooldown wait 12 seconds " + XSS }],
      ["error", { error: XSS2 }],
      ["nonmatch", {}],
      ["loading", {}],
    ];
    for (const [kind, data] of cases) {
      t.renderCheckResult(kind, data);
      const s = scan("#check-result");
      res.kinds[kind] = { bad: s.bad, attrs: s.attrs, fired: s.fired, literal: s.text.includes("<") || s.text.includes(XSS) };
    }
    t.state.matches = [
      { match_id: XSS + "-" + XSS2, peer_did: XSS2, peer_contact_public_key: XSS, completed: true, completed_at: XSS, share_ready: true, both_consented: true, you_consented: true, peer_consented: true, you_attested: false, peer_attested: false },
      { match_id: "m2", peer_did: XSS3, peer_contact_public_key: "", completed: false, completed_at: "not-a-timestamp", share_ready: false, both_consented: false, you_consented: false, peer_consented: false, you_attested: false, peer_attested: false },
    ];
    t.renderMatches();
    const ms = scan("#matches-list");
    res.matches = { bad: ms.bad, attrs: ms.attrs, fired: ms.fired, cards: document.querySelectorAll("#matches-list .match").length, literal: ms.text.includes(XSS), invalid_ts: ms.text.includes("INVALID TIMESTAMP") };
    return res;
  }, { XSS, XSS2, XSS3 });
  const allKindsSafe = Object.values(hostile2.kinds).every((k) => k.bad === 0 && k.attrs === 0 && k.fired === 0);
  check("dynamic.check_result_xss_escaped", allKindsSafe && hostile2.kinds.cooldown.literal && hostile2.kinds.error.literal, hostile2.kinds);
  check("dynamic.matches_xss_escaped", hostile2.matches.bad === 0 && hostile2.matches.attrs === 0 && hostile2.matches.fired === 0 && hostile2.matches.cards === 2 && hostile2.matches.invalid_ts === true, hostile2.matches);

  // 3. Error paths: stub SDK calls with errors containing canary + XSS.
  const errRes = await page.evaluate(async ({ canary, XSS }) => {
    const t = window.__xssTest;
    const e = new Error("sdk failure " + canary + " prefix=" + canary.slice(0, 10) + " suffix=" + canary.slice(-10) + " length=66 sha256=deadbeef " + XSS);
    e.status = 500;
    t.state.client = { executeAndDecode: async () => { throw e; }, getBalance: async () => ({ available: "1000000" }) };
    await t.loadTesters();
    await t.refreshMatches();
    await t.checkMatch("did:t3n:candidate");
    const global = document.querySelector("#global-status").textContent;
    const list = document.querySelector("#matches-list").textContent;
    const chk = document.querySelector("#check-result").textContent;
    const dom = document.documentElement.outerHTML;
    const events = JSON.stringify(window.__appEvents || []);
    const plain = t.errText(e, canary);
    const root = document.querySelector("#check-result");
    const bad = root.querySelectorAll("img, script, svg").length;
    return { global, list, chk, dom, events, plain, bad, fired: window.__xss || 0 };
  }, { canary, XSS });
  check("dynamic.error_paths_scrub_key", !hasCanary(errRes.global) && !hasCanary(errRes.list) && !hasCanary(errRes.chk) && !hasCanary(errRes.dom) && !hasCanary(errRes.events) && !hasCanary(errRes.plain), { global: errRes.global.slice(0, 180), check: errRes.chk.slice(0, 180), plain: errRes.plain.slice(0, 180) });
  check("dynamic.error_paths_redacted_marker", /\[redacted\]/.test(errRes.global) && /\[redacted\]/.test(errRes.chk) && /\[redacted\]/.test(errRes.plain));
  check("dynamic.error_paths_no_xss", errRes.bad === 0 && errRes.fired === 0 && !errRes.dom.includes('<img src="x"') && errRes.dom.includes("&lt;img"), { bad: errRes.bad, fired: errRes.fired });

  // 4. Connect path with fake format-valid canary key: upstream mocked to return
  // an error containing the canary + XSS. Key must never appear anywhere.
  await page.route("**/t3n/**", (route) => {
    const r = route.request();
    logs.requests.push({ url: r.url(), method: r.method(), body: r.postData() || "" });
    const body = JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "invalid developer key " + canary + " prefix=" + canary.slice(0, 10) + " " + XSS }, id: "1" });
    return route.fulfill({ status: 401, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "session-id" }, body });
  });
  await page.fill('[data-testid="key-input"]', canary);
  await page.click('[data-testid="btn-connect"]');
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="auth-status"]')?.textContent || "";
    const b = document.querySelector('[data-testid="btn-connect"]');
    return s.length > 0 && !s.startsWith("Connecting") && b && !b.disabled;
  }, null, { timeout: 30000 });
  const connectState = await page.evaluate(async () => {
    const storage = [];
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i++) { const k = store.key(i); storage.push(k + "=" + store.getItem(k)); }
    }
    const dbs = typeof indexedDB !== "undefined" && indexedDB.databases ? await indexedDB.databases().catch(() => []) : [];
    return {
      status: document.querySelector('[data-testid="auth-status"]').textContent,
      key_value: document.querySelector('[data-testid="key-input"]').value,
      aria_invalid: document.querySelector('[data-testid="key-input"]').getAttribute("aria-invalid"),
      dom: document.documentElement.outerHTML,
      url: location.href,
      title: document.title,
      storage: storage.join("\n"),
      dbs: JSON.stringify(dbs),
      events: JSON.stringify(window.__appEvents || []),
      fired: window.__xss || 0,
    };
  });
  const cookies = await ctx.cookies();
  const requestHay = logs.requests.map((r) => r.url + " " + r.body).join("\n");
  check("dynamic.canary_connect_friendly_auth_error", /Authentication rejected/.test(connectState.status) && connectState.key_value === "" && connectState.aria_invalid === "true", connectState.status.slice(0, 140));
  check("dynamic.canary_not_in_dom_url_storage_events", !hasCanary(connectState.dom) && !hasCanary(connectState.url) && !hasCanary(connectState.title) && !hasCanary(connectState.storage) && !hasCanary(connectState.dbs) && !hasCanary(connectState.events) && !hasCanary(JSON.stringify(cookies)));
  check("dynamic.canary_not_in_network_payload_or_url", !hasCanary(requestHay) && logs.requests.filter((r) => new URL(r.url).pathname.startsWith("/t3n/")).length > 0, { t3n_requests: logs.requests.filter((r) => new URL(r.url).pathname.startsWith("/t3n/")).length });
  check("dynamic.canary_not_in_console_or_page_errors", !hasCanary(logs.console.join("\n")) && !hasCanary(logs.pageerrors.join("\n")), { console: logs.console.length, pageerrors: logs.pageerrors.length });
  check("dynamic.canary_error_no_xss_executed", connectState.fired === 0 && !hasCanary(connectState.status));
  check("dynamic.canary_values_not_in_evidence_scope", canary !== "" && !JSON.stringify(out).includes(canary));
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 300));
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { if (child) await stop(child.child || child); } catch {}
  const serverLog = child ? (child.log.out + child.log.err) : "";
  check("dynamic.canary_not_in_server_logs", !hasCanary(serverLog) && serverLog === "", { log_length: serverLog.length });
  out.canary_values_stored_in_evidence = false;
  out.checks.all_ok = Object.keys(out.checks).filter((k) => k !== "all_ok").every((k) => out.checks[k] === true);
  out.stamp_end = new Date().toISOString();
  out.ok = !out.fatal && out.checks.all_ok === true;
  await writeFile("evidence/xss-audit.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ written: "evidence/xss-audit.json", ok: out.ok, checks: Object.keys(out.checks).length, failed: Object.entries(out.checks).filter(([, v]) => v !== true).map(([k]) => k), fatal: out.fatal || null }));
  if (!out.ok) process.exit(1);
}
