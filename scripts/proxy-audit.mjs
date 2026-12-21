// Phase 2.3 proxy audit: exact SDK allowlist, body limit, header allowlists.
import { writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import http from "node:http";
import { filterRequestHeaders, filterResponseHeaders, PROXY_ALLOW, MAX_BODY, RATE_MAX_REQUESTS, RATE_MAX_POST, rememberAffinity, affinityCookie, extractAffinityCookie } from "../server.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { stamp_start: new Date().toISOString(), checks: {}, measurements: {}, server: {}, fatal: null };
const check = (name, cond, detail = "") => {
  out.checks[name] = Boolean(cond);
  if (detail !== "") out.measurements[name] = typeof detail === "string" ? detail.slice(0, 400) : detail;
  if (!cond) console.error("FAIL", name, typeof detail === "string" ? detail.slice(0, 200) : "");
};

function rawReq(port, method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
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

const P1 = 18821;
const P2 = 18822;
const P3 = 18823;
let s1;
let s2;
let s3;
try {
  const allowed = [...PROXY_ALLOW].sort();
  check("allowlist.exact_sdk_methods_paths", JSON.stringify(allowed) === JSON.stringify(["GET /api/contracts/current", "GET /api/trust-manifest", "GET /status", "POST /api/rpc"]), allowed);
  check("body_limit.stricter_than_4mb", MAX_BODY === 256 * 1024 && MAX_BODY < 4 * 1024 * 1024, `max_body=${MAX_BODY}`);

  const reqIn = { cookie: "sid=visitor", authorization: "Bearer visitor", "session-id": "sdk-session", "content-type": "application/json", "x-forwarded-for": "1.2.3.4" };
  const filteredIn = filterRequestHeaders(reqIn);
  check("headers.no_cookie_or_authorization_forwarded", !("cookie" in filteredIn) && !("authorization" in filteredIn) && filteredIn["session-id"] === "sdk-session" && filteredIn["content-type"] === "application/json" && !("x-forwarded-for" in filteredIn), Object.keys(filteredIn));
  const resIn = { "set-cookie": "up=1; HttpOnly", "content-type": "application/json", "session-id": "srv-session", "x-frame-options": "ALLOWALL" };
  const filteredOut = filterResponseHeaders(resIn);
  check("headers.no_set_cookie_forwarded", !("set-cookie" in filteredOut) && filteredOut["content-type"] === "application/json" && filteredOut["session-id"] === "srv-session" && !("x-frame-options" in filteredOut), Object.keys(filteredOut));
  // Upstream affinity cookie is kept server-side per session-id, never sent to browser.
  rememberAffinity("sid-a", ['GCLB="abc123"; Path=/; HttpOnly', "tracker=no"]);
  const affA = affinityCookie("sid-a");
  const affB = affinityCookie("sid-b");
  rememberAffinity("sid-c", ["other=1; Path=/"]);
  check("affinity.server_side_only_gclb_by_session", affA === 'GCLB="abc123"' && affB === "" && affinityCookie("sid-c") === "" && extractAffinityCookie(['X="1"; Path=/', 'GCLB="z"; HttpOnly']) === 'GCLB="z"', { affA, affB, sid_c: affinityCookie("sid-c") });

  s1 = spawnServer(P1);
  out.server.healthz = await waitHealth(P1);
  const okTrust = await rawReq(P1, "GET", "/t3n/api/trust-manifest");
  const okStatus = await rawReq(P1, "GET", "/t3n/status");
  const okAttest = await rawReq(P1, "GET", "/t3n/status?attestation=1");
  const okContracts = await rawReq(P1, "GET", "/t3n/api/contracts/current?name=z%3A761ddd841b74b45e4d44cb31bf470e813b604f77%3Atester");
  const okTee = await rawReq(P1, "GET", "/t3n/api/contracts/current?name=tee%3Aauthorisations%2Fcontracts");
  out.measurements.allowed_sdk_paths = { trust: okTrust.status, status: okStatus.status, attest: okAttest.status, contracts: okContracts.status, tee: okTee.status };
  check("allowlist.get_trust_manifest_allowed", okTrust.status === 200);
  check("allowlist.get_status_allowed", okStatus.status === 200 && okAttest.status === 200);
  check("allowlist.get_contracts_current_allowed", okContracts.status === 200 && okTee.status === 200);

  const denied = [
    ["POST", "/t3n/status", 405],
    ["GET", "/t3n/api/rpc", 405],
    ["OPTIONS", "/t3n/status", 405],
    ["DELETE", "/t3n/status", 405],
    ["GET", "/t3n/", 405],
    ["POST", "/t3n/api/unknown", 405],
    ["GET", "/t3n/status?x=1", 400],
    ["GET", "/t3n/status?attestation=2", 400],
    ["GET", "/t3n/api/contracts/current", 400],
    ["GET", "/t3n/api/contracts/current?name=other", 400],
    ["GET", "/t3n/api/contracts/current?name=tee%3Aauthorisations%2Fcontracts&x=1", 400],
    ["GET", "/t3n/api/rpc?x=1", 405],
    ["GET", "/t3n/../status", 400],
    ["GET", "/t3n/api/%72pc", 400],
  ];
  const deniedResults = [];
  for (const [m, p, expected] of denied) {
    const r = await rawReq(P1, m, p);
    deniedResults.push({ method: m, path: p, status: r.status, expected, upstream_echo: /trust|testnet|jsonrpc/i.test(r.text) });
  }
  out.measurements.denied_requests = deniedResults;
  check("allowlist.disallowed_methods_paths_rejected", deniedResults.every((r) => r.status === r.expected && r.upstream_echo === false), deniedResults.map((r) => `${r.method} ${r.path}=${r.status}`).join(","));
  const wrongType = await rawReq(P1, "POST", "/t3n/api/rpc", { "content-type": "text/plain" }, "{}");
  check("body.wrong_content_type_415", wrongType.status === 415, `status=${wrongType.status}`);

  const huge = Buffer.alloc(MAX_BODY + 1024, 0x61);
  const big = await rawReq(P1, "POST", "/t3n/api/rpc", { "content-type": "application/json", "content-length": String(huge.length) }, huge);
  check("body.oversize_413", big.status === 413 && /payload too large/i.test(big.text), `status=${big.status}`);
  const getBody = await rawReq(P1, "GET", "/t3n/status", { "content-length": "2" }, "{}");
  check("body.get_body_rejected_400", getBody.status === 400, `status=${getBody.status}`);
  check("proxy.no_set_cookie_header_from_upstream", !Object.keys((await rawReq(P1, "GET", "/t3n/status")).headers).includes("set-cookie"));
  check("server.no_stdout_or_stderr_logs", s1.log.out === "" && s1.log.err === "", { stdout: s1.log.out.length, stderr: s1.log.err.length });

  // Per-IP total request rate limit (fresh server): 120 allowed, 121st -> 429.
  s2 = spawnServer(P2);
  await waitHealth(P2);
  let total429 = 0;
  let first429At = null;
  for (let i = 1; i <= RATE_MAX_REQUESTS + 2; i++) {
    const r = await rawReq(P2, "GET", "/t3n/not-allowed");
    if (r.status === 429) { total429++; if (first429At === null) first429At = i; }
  }
  out.measurements.rate_limit_total = { max: RATE_MAX_REQUESTS, first_429_at: first429At, count_429: total429 };
  check("rate_limit.total_429_after_limit", first429At === RATE_MAX_REQUESTS + 1 && total429 >= 2, out.measurements.rate_limit_total);

  // Per-IP POST rate limit (fresh server): 60 allowed, 61st -> 429.
  s3 = spawnServer(P3);
  await waitHealth(P3);
  let post429 = 0;
  let firstPost429 = null;
  for (let i = 1; i <= RATE_MAX_POST + 2; i++) {
    const r = await rawReq(P3, "POST", "/t3n/not-allowed", { "content-type": "application/json" }, "{}");
    if (r.status === 429) { post429++; if (firstPost429 === null) firstPost429 = i; }
  }
  out.measurements.rate_limit_post = { max: RATE_MAX_POST, first_429_at: firstPost429, count_429: post429 };
  check("rate_limit.post_429_after_limit", firstPost429 === RATE_MAX_POST + 1 && post429 >= 2, out.measurements.rate_limit_post);

  check("rate_limit.servers_log_empty", s2.log.out === "" && s2.log.err === "" && s3.log.out === "" && s3.log.err === "", { s2: [s2.log.out.length, s2.log.err.length], s3: [s3.log.out.length, s3.log.err.length] });
  out.checks.all_ok = Object.values(out.checks).every(Boolean);
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 300));
} finally {
  for (const s of [s1, s2, s3]) if (s) await stop(s.child);
  out.stamp_end = new Date().toISOString();
  out.ok = !out.fatal && Object.values(out.checks).every(Boolean);
  await writeFile("evidence/proxy-audit.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ written: "evidence/proxy-audit.json", ok: out.ok, checks: Object.keys(out.checks).length, failed: Object.entries(out.checks).filter(([, v]) => !v).map(([k]) => k), fatal: out.fatal || null }));
  if (!out.ok) process.exit(1);
}


