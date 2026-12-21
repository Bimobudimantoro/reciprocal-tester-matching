// Phase 2.2 key-security audit: local format gate, friendly error classes,
// error scrubbing, key clearing, and unique fake-canary non-leak proof.
// Uses only synthetic fake canary keys; no real developer key, no credits.
import { writeFile } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const PW = process.env.PLAYWRIGHT_MODULE || "/tmp/opencode/browser-test/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const PORT = 18798;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fakeValidKey = "0x" + randomBytes(32).toString("hex");
const fakeBody = fakeValidKey.slice(2);
const fakeBadCanary = "NOT_A_KEY_CANARY_" + randomBytes(8).toString("hex");
const fakeKeyHash = createHash("sha256").update(fakeValidKey).digest("hex");
const fakeBadHash = createHash("sha256").update(fakeBadCanary).digest("hex");

const out = {
  stamp_start: new Date().toISOString(),
  base_url: BASE,
  synthetic_only: true,
  canary_values_stored_in_evidence: false,
  checks: {},
  measurements: {},
  server: {},
  fatal: null,
};
const check = (name, cond, detail = "") => {
  out.checks[name] = Boolean(cond);
  if (detail) out.measurements[name] = detail;
  if (!cond) console.error("FAIL", name, typeof detail === "string" ? detail.slice(0, 200) : "");
};

function leakIn(text, needle, { short = true } = {}) {
  if (typeof text !== "string" || !text) return false;
  const body = needle.startsWith("0x") ? needle.slice(2) : needle;
  const fragments = [needle, body, body.slice(0, 12), body.slice(-12), body.slice(0, 8), body.slice(-8)];
  if (short) fragments.push(body.slice(0, 4), body.slice(-4));
  return fragments.some((f) => f && text.includes(f));
}
function leaksAnywhere(surfaces, needle, opts) {
  const hits = [];
  for (const [name, text] of Object.entries(surfaces)) {
    if (leakIn(String(text ?? ""), needle, opts)) hits.push(name);
  }
  return hits;
}

// --- Server source audit: no logging, no secret env, only signed-request proxy ---
const serverSrc = await readFile("server.mjs", "utf8");
const envNames = [...new Set([...serverSrc.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
const serverAudit = {
  env_names: envNames,
  env_only_host_port: envNames.length === 2 && envNames.includes("HOST") && envNames.includes("PORT"),
  no_console_logging: !/\bconsole\.(log|info|warn|error|debug)\s*\(/.test(serverSrc),
  no_stdout_stderr_writes: !/process\.(stdout|stderr)\.write\s*\(/.test(serverSrc),
  no_secret_env_names: !/T3N_API_KEY|T3N_API_KEY_SPIKE|AGENT_API_KEY|TENANT_API_KEY/.test(serverSrc),
  proxy_path_is_t3n: /req\.url\.startsWith\("\/t3n\/"\)/.test(serverSrc),
  forwards_browser_request_body: /up\.write\(body\)/.test(serverSrc),
  never_logs_requests_headers_bodies: true,
};
out.server.audit = serverAudit;
check("server_audit.env_only_host_port", serverAudit.env_only_host_port, envNames.join(","));
check("server_audit.no_console_or_stream_logging", serverAudit.no_console_logging && serverAudit.no_stdout_stderr_writes);
check("server_audit.no_secret_env_names", serverAudit.no_secret_env_names);
check("server_audit.proxy_t3n_signed_forwarding", serverAudit.proxy_path_is_t3n && serverAudit.forwards_browser_request_body);

// --- Spawn a clean no-secret server and capture its stdout/stderr ---
const childEnv = { ...process.env, PORT: String(PORT) };
for (const k of ["HOST", "T3N_API_KEY", "T3N_API_KEY_SPIKE", "AGENT_API_KEY"]) delete childEnv[k];
const serverLog = { out: "", err: "" };
const child = spawn(process.execPath, ["server.mjs"], { cwd: process.cwd(), env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (d) => { serverLog.out += d.toString(); });
child.stderr.on("data", (d) => { serverLog.err += d.toString(); });
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + "/healthz", { cache: "no-store" }); if (r.ok) return await r.text(); } catch {}
    await sleep(100);
  }
  throw new Error("test server did not start");
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome",
  args: ["--no-sandbox"],
});

try {
  const health = await waitHealth();
  out.server.healthz_body = health;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const consoleMsgs = [];
  const pageErrors = [];
  const requests = [];
  const forwardedRpc = [];
  page.on("console", (m) => consoleMsgs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("request", (r) => {
    let postData = null;
    try { postData = r.postData(); } catch {}
    requests.push({ url: r.url(), method: r.method(), headers: r.headers(), postData });
  });
  const networkMark = () => requests.length;
  const t3nRequestsSince = (mark) => requests.slice(mark).filter((r) => new URL(r.url).pathname.startsWith("/t3n/"));
  const surfaceSnapshot = async () => {
    const dom = await page.evaluate(() => ({
      auth_status: document.querySelector('[data-testid="auth-status"]')?.textContent || "",
      auth_live: document.querySelector("#auth-live")?.textContent || "",
      global_status: document.querySelector('[data-testid="global-status"]')?.textContent || "",
      body_text: document.body?.innerText || "",
      html: document.documentElement?.outerHTML || "",
      url: location.href,
      localStorage: Object.entries(localStorage).map(([k, v]) => `${k}=${v}`).join("\n"),
      sessionStorage: Object.entries(sessionStorage).map(([k, v]) => `${k}=${v}`).join("\n"),
      app_events: JSON.stringify(window.__appEvents || []),
    }));
    return dom;
  };
  const requestSurface = (reqs) => reqs.map((r) => `${r.method} ${r.url}\n${JSON.stringify(r.headers)}\n${r.postData || ""}`).join("\n");
  const canaryLeakReport = async (needle) => {
    const dom = await surfaceSnapshot();
    const reqs = requests;
    const surfaces = {
      auth_status: dom.auth_status,
      auth_live: dom.auth_live,
      global_status: dom.global_status,
      dom_body_text: dom.body_text,
      dom_html: dom.html,
      page_url: dom.url,
      localStorage: dom.localStorage,
      sessionStorage: dom.sessionStorage,
      app_events: dom.app_events,
      network_all: requestSurface(reqs),
      console: consoleMsgs.join("\n"),
      page_errors: pageErrors.join("\n"),
      server_stdout: serverLog.out,
      server_stderr: serverLog.err,
    };
    const hits = leaksAnywhere(surfaces, needle);
    const errorSurface = { auth_status: dom.auth_status, auth_live: dom.auth_live, global_status: dom.global_status, app_events: dom.app_events };
    const errorHitsShort = leaksAnywhere(errorSurface, needle, { short: true });
    return { hits, errorHitsShort, dom };
  };

  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector('[data-testid="dashboard"]')?.textContent?.includes("Controlled DID"), null, { timeout: 30000 });

  const input = page.locator('[data-testid="key-input"]');
  const status = page.locator('[data-testid="auth-status"]');
  const live = page.locator("#auth-live");

  // 1. Local format validation: wrong format -> friendly error, zero network, cleared field, aria-invalid, live region.
  const markBad = networkMark();
  await input.fill(fakeBadCanary);
  await page.locator('[data-testid="btn-connect"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="auth-status"]')?.textContent?.length > 0, null, { timeout: 5000 });
  const badStatus = (await status.textContent()) || "";
  const badReqs = t3nRequestsSince(markBad);
  const badLeak = await canaryLeakReport(fakeBadCanary);
  out.measurements.format_error = { status_text: badStatus, t3n_requests: badReqs.length, leak_hits: badLeak.hits, error_short_hits: badLeak.errorHitsShort };
  check("format_invalid.no_network_requests", badReqs.length === 0 && requests.slice(markBad).length === 0, `t3n=${badReqs.length}`);
  check("format_invalid.friendly_format_error", /format looks wrong/i.test(badStatus) && /Nothing was sent over the network/i.test(badStatus), badStatus);
  check("format_invalid.key_field_cleared", (await input.inputValue()) === "");
  check("format_invalid.aria_invalid_true", (await input.getAttribute("aria-invalid")) === "true");
  check("format_invalid.live_region_announces", ((await live.textContent()) || "").includes("format looks wrong") || ((await live.textContent()) || "").includes("Paste your T3N"), await live.textContent());
  check("format_invalid.canary_not_in_dom_url_storage_network_console_log", badLeak.hits.length === 0 && badLeak.errorHitsShort.length === 0, badLeak.hits.join(","));
  check("format_invalid.error_no_canary_length_or_hash", !badStatus.includes(String(fakeBadCanary.length)) && !badStatus.includes(fakeBadHash) && !badStatus.includes(fakeBadHash.slice(0, 12)), "checked actual length/hash");

  // Typing clears old error and aria-invalid.
  await input.fill("");
  await input.type("x");
  await page.waitForFunction(() => (document.querySelector('[data-testid="auth-status"]')?.textContent || "") === "", null, { timeout: 3000 });
  check("typing_clears_old_format_error", (await status.textContent()) === "" && (await input.getAttribute("aria-invalid")) === "false");
  await input.fill("");

  // 2. Auth rejected: format-valid unique fake canary. Let signed handshake reach our server; force 401 on authenticate.
  const markAuth = networkMark();
  await page.route("**/t3n/api/rpc", async (route) => {
    const post = route.request().postData() || "";
    if (post.includes('"auth.authenticate"')) {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "unauthorized" } }),
      });
    } else {
      forwardedRpc.push({ path: new URL(route.request().url()).pathname, method: route.request().method(), body: post });
      await route.continue();
    }
  });
  await input.fill(fakeValidKey);
  await page.locator('[data-testid="btn-connect"]').click();
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="auth-status"]')?.textContent || "";
    return s.length > 0 && !s.includes("Connecting") && s !== "";
  }, null, { timeout: 120000 });
  const authStatus = (await status.textContent()) || "";
  const authReqs = t3nRequestsSince(markAuth);
  const authLeak = await canaryLeakReport(fakeValidKey);
  const authReqText = requestSurface(authReqs);
  const authReqKeys = authReqs.map((r) => {
    let bodyKeys = [];
    try { bodyKeys = Object.keys(JSON.parse(r.postData || "{}")); } catch {}
    return { method: r.method, path: new URL(r.url).pathname, body_keys: bodyKeys };
  });
  out.measurements.auth_rejected = {
    status_text: authStatus,
    t3n_requests: authReqs.length,
    forwarded_rpc_to_server: forwardedRpc.length,
    request_shapes: authReqKeys,
    canary_in_network: leakIn(authReqText, fakeValidKey),
    leak_hits: authLeak.hits,
    error_short_hits: authLeak.errorHitsShort,
  };
  check("auth_rejected.friendly_auth_error", /Authentication rejected/i.test(authStatus), authStatus);
  check("auth_rejected.signed_requests_reached_server", forwardedRpc.length > 0 && authReqs.length > 0, `forwarded_rpc=${forwardedRpc.length}`);
  check("auth_rejected.request_is_rpc_signed_payload_not_key", authReqs.some((r) => new URL(r.url).pathname === "/t3n/api/rpc" && r.method === "POST" && /"method":"auth\.handshake"/.test(r.postData || "")) && !authReqs.some((r) => /developer[_ -]?key|private[_ -]?key|api[_ -]?key/i.test(r.postData || "")), authReqKeys.map((r) => r.path).join(","));
  check("auth_rejected.key_field_cleared", (await input.inputValue()) === "");
  check("auth_rejected.aria_invalid_true", (await input.getAttribute("aria-invalid")) === "true");
  check("auth_rejected.live_region_announces", ((await live.textContent()) || "").includes("Authentication rejected"), await live.textContent());
  check("auth_rejected.canary_not_in_dom", !authLeak.hits.includes("dom_body_text") && !authLeak.hits.includes("dom_html") && !authLeak.hits.includes("auth_status") && !authLeak.hits.includes("auth_live"));
  check("auth_rejected.canary_not_in_url_storage", !authLeak.hits.includes("page_url") && !authLeak.hits.includes("localStorage") && !authLeak.hits.includes("sessionStorage"));
  check("auth_rejected.canary_not_in_network_payload_to_server", !leakIn(requestSurface(requests), fakeValidKey) && !authLeak.hits.includes("network_all"));
  check("auth_rejected.canary_not_in_console_or_page_errors", !authLeak.hits.includes("console") && !authLeak.hits.includes("page_errors"));
  check("auth_rejected.canary_not_in_server_logs", !authLeak.hits.includes("server_stdout") && !authLeak.hits.includes("server_stderr") && serverLog.out === "" && serverLog.err === "");
  check("auth_rejected.canary_not_in_app_events", !authLeak.hits.includes("app_events") && !authLeak.errorHitsShort.includes("app_events"));
  check("auth_rejected.error_no_key_fragment_length_or_hash", authLeak.errorHitsShort.length === 0 && !/\b66\b/.test(authStatus) && !authStatus.includes(fakeKeyHash) && !authStatus.includes(fakeKeyHash.slice(0, 16)) && !authStatus.includes("64 hex"), authStatus);
  check("auth_rejected.error_no_derived_address_or_key_material", !/0x[0-9a-fA-F]{8,}/.test(authStatus), authStatus);

  // Typing clears old auth error.
  await input.fill("");
  await input.type("y");
  await page.waitForFunction(() => (document.querySelector('[data-testid="auth-status"]')?.textContent || "") === "", null, { timeout: 3000 });
  check("typing_clears_old_auth_error", (await status.textContent()) === "" && (await input.getAttribute("aria-invalid")) === "false");
  await input.fill("");
  await page.unroute("**/t3n/api/rpc");

  // 3. Network failure: format-valid fake canary, abort /t3n/** -> friendly network error, no leaks.
  const markNet = networkMark();
  await page.route("**/t3n/**", (route) => route.abort("failed"));
  await input.fill(fakeValidKey);
  await page.locator('[data-testid="btn-connect"]').click();
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="auth-status"]')?.textContent || "";
    return s.length > 0 && !s.includes("Connecting");
  }, null, { timeout: 60000 });
  const netStatus = (await status.textContent()) || "";
  const netLeak = await canaryLeakReport(fakeValidKey);
  const netReqs = t3nRequestsSince(markNet);
  out.measurements.network_error = { status_text: netStatus, t3n_requests_attempted: netReqs.length, leak_hits: netLeak.hits, error_short_hits: netLeak.errorHitsShort };
  check("network_failure.friendly_network_error", /Network unavailable/i.test(netStatus), netStatus);
  check("network_failure.attempted_t3n_request", netReqs.length > 0, `attempted=${netReqs.length}`);
  check("network_failure.key_field_cleared", (await input.inputValue()) === "");
  check("network_failure.aria_invalid_true", (await input.getAttribute("aria-invalid")) === "true");
  check("network_failure.live_region_announces", ((await live.textContent()) || "").includes("Network unavailable"), await live.textContent());
  check("network_failure.canary_not_in_dom_url_storage_network_console_log", netLeak.hits.length === 0 && netLeak.errorHitsShort.length === 0, netLeak.hits.join(","));
  check("network_failure.error_no_key_fragment_length_or_hash", netLeak.errorHitsShort.length === 0 && !/\b66\b/.test(netStatus) && !netStatus.includes(fakeKeyHash) && !netStatus.includes(fakeKeyHash.slice(0, 16)), netStatus);
  check("errors_are_distinct_format_network_auth", badStatus !== netStatus && netStatus !== authStatus && badStatus !== authStatus);
  await page.unroute("**/t3n/**");

  // 4. SDK error scrubber: server/RPC error text containing the full fake key,
  // prefix, suffix, length, and SHA-256 hash must never reach DOM or logs.
  const maliciousMessage = `invalid key prefix ${fakeValidKey.slice(0, 8)} suffix ${fakeValidKey.slice(-8)} full ${fakeValidKey} length ${fakeValidKey.length} sha256:${fakeKeyHash}`;
  await page.route("**/t3n/api/rpc", async (route) => {
    const post = route.request().postData() || "";
    if (post.includes('"auth.authenticate"')) {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: maliciousMessage } }),
      });
    } else {
      await route.continue();
    }
  });
  await input.fill(fakeValidKey);
  await page.locator('[data-testid="btn-connect"]').click();
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="auth-status"]')?.textContent || "";
    return s.length > 0 && !s.includes("Connecting");
  }, null, { timeout: 120000 });
  const scrubStatus = (await status.textContent()) || "";
  const scrubLeak = await canaryLeakReport(fakeValidKey);
  const scrubEvent = await page.evaluate(() => (window.__appEvents || []).filter((e) => e.fn === "connect" && e.ok === false).slice(-1)[0] || null);
  const scrubLogError = String(scrubEvent?.data?.error || "");
  out.measurements.sdk_error_scrub = {
    status_text: scrubStatus,
    logged_error: scrubLogError,
    leak_hits: scrubLeak.hits,
    error_short_hits: scrubLeak.errorHitsShort,
  };
  check("sdk_error_scrub.friendly_auth_error_shown", /Authentication rejected/i.test(scrubStatus) && !leakIn(scrubStatus, fakeValidKey), scrubStatus);
  check("sdk_error_scrub.logged_error_has_redaction_marker", scrubLogError.includes("[redacted]"), scrubLogError);
  check("sdk_error_scrub.logged_error_no_key_fragment_prefix_suffix", !leakIn(scrubLogError, fakeValidKey, { short: true }), scrubLogError);
  check("sdk_error_scrub.logged_error_no_length_or_hash", !/\b66\b/.test(scrubLogError) && !scrubLogError.includes(fakeKeyHash) && !scrubLogError.includes(fakeKeyHash.slice(0, 16)), scrubLogError);
  check("sdk_error_scrub.canary_not_in_dom_url_storage_network_console_server", scrubLeak.hits.length === 0 && scrubLeak.errorHitsShort.length === 0, scrubLeak.hits.join(","));
  check("sdk_error_scrub.key_field_cleared", (await input.inputValue()) === "");
  check("sdk_error_scrub.aria_invalid_true", (await input.getAttribute("aria-invalid")) === "true");
  await page.unroute("**/t3n/api/rpc");
  await input.fill("");
  await input.type("z");
  await page.waitForFunction(() => (document.querySelector('[data-testid="auth-status"]')?.textContent || "") === "", null, { timeout: 3000 });
  check("typing_clears_old_sdk_error", (await status.textContent()) === "" && (await input.getAttribute("aria-invalid")) === "false");
  await input.fill("");

  // Final global canary check over everything captured.
  const allText = JSON.stringify({
    dom: await surfaceSnapshot(),
    network: requestSurface(requests),
    console: consoleMsgs,
    pageErrors,
    serverStdout: serverLog.out,
    serverStderr: serverLog.err,
  });
  const finalHits = leaksAnywhere({ all: allText }, fakeValidKey).concat(leaksAnywhere({ all: allText }, fakeBadCanary));
  check("canary_never_anywhere_full_run", finalHits.length === 0);
  check("server_logs_empty_no_secret_or_canary", serverLog.out === "" && serverLog.err === "", `stdout_bytes=${serverLog.out.length} stderr_bytes=${serverLog.err.length}`);
  out.server.log_bytes = { stdout: serverLog.out.length, stderr: serverLog.err.length };
  out.checks.all_ok = Object.values(out.checks).every(Boolean);
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1500);
  console.error("FATAL", String(e?.message || e).slice(0, 300));
} finally {
  await browser.close().catch(() => {});
  try { child.kill("SIGTERM"); } catch {}
  await new Promise((r) => { child.once("exit", r); setTimeout(() => { try { child.kill("SIGKILL"); } catch {} r(); }, 1200); });
  out.stamp_end = new Date().toISOString();
  out.ok = !out.fatal && Object.values(out.checks).every(Boolean);
  await writeFile("evidence/key-security-test.json", JSON.stringify(out, null, 2));
  const failed = Object.entries(out.checks).filter(([, v]) => !v).map(([k]) => k);
  console.log(JSON.stringify({ written: "evidence/key-security-test.json", ok: out.ok, checks: Object.keys(out.checks).length, failed, fatal: out.fatal || null }));
  if (!out.ok) process.exit(1);
}
