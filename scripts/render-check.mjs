// Render-readiness audit: static config + real server bind/health/restart checks.
// Spawns server.mjs with no secrets; prints only boolean/status evidence, never env values.
import { readFile, writeFile } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";

const read = (p) => readFile(p, "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secretValues = ["T3N_API_KEY", "T3N_API_KEY_SPIKE", "AGENT_API_KEY"].map((k) => process.env[k]).filter((v) => typeof v === "string" && v.length >= 8);
const out = { stamp_start: new Date().toISOString(), checks: {}, config: {}, server: {}, dashboard_restart: {}, secret_values_printed: false };
const check = (name, cond, detail = "") => { out.checks[name] = { ok: Boolean(cond), detail }; if (!cond) console.error("FAIL", name, detail); };

const render = await read("render.yaml");
const nodeVersion = (await read(".node-version")).trim();
const serverSrc = await read("server.mjs");
const pkg = JSON.parse(await read("package.json"));

check("render.yaml.free_plan", /plan:\s*free\b/.test(render));
check("render.yaml.node_runtime", /runtime:\s*node\b/.test(render));
check("render.yaml.build_command", /buildCommand:\s*npm ci && npm run build:web\b/.test(render));
check("render.yaml.start_command", /startCommand:\s*node server\.mjs\b/.test(render));
check("render.yaml.health_check", /healthCheckPath:\s*\/healthz\b/.test(render));
check("render.yaml.node_version_pinned", new RegExp(`key:\\s*NODE_VERSION\\s*\\n\\s*value:\\s*${nodeVersion.replace(/\./g, "\\.")}`).test(render));
check("node_version.exact_24_24_0", nodeVersion === "24.24.0" && /value:\s*24\.24\.0\b/.test(render), `file=${nodeVersion}`);
check("render.yaml.auto_deploy_enabled", /autoDeploy:\s*true\b/.test(render));
const renderKeys = [...render.matchAll(/-\s*key:\s*([A-Z0-9_]+)/g)].map((m) => m[1]);
check("render.yaml.no_secret_env_names", renderKeys.every((k) => !/T3N_API_KEY|T3N_API_KEY_SPIKE|AGENT_API_KEY|TENANT_API_KEY|API_KEY|SECRET|TOKEN|PASSWORD/i.test(k)) && renderKeys.length === 2, renderKeys.join(","));
check("node_version.file", /^\d+\.\d+\.\d+$/.test(nodeVersion));
const envNames = [...new Set([...serverSrc.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
out.config = { node_version: nodeVersion, server_env_names: envNames, render_env_keys: [...render.matchAll(/-\s*key:\s*([A-Z0-9_]+)/g)].map((m) => m[1]) };
check("server.env_only_port_host", envNames.length === 2 && envNames.includes("PORT") && envNames.includes("HOST"), JSON.stringify(envNames));
check("server.no_secret_env", !/T3N_API_KEY|AGENT_API_KEY|TENANT_API_KEY/.test(serverSrc));
check("server.host_default_rule", /PORT_SET\s*\?\s*"0\.0\.0\.0"\s*:\s*"127\.0\.0\.1"/.test(serverSrc));
check("server.port_env", /process\.env\.PORT/.test(serverSrc));
check("package.build_web_script", pkg.scripts?.["build:web"] === "node scripts/build-web.mjs");

function listenLine(port) {
  const ss = execFileSync("ss", ["-ltn"], { encoding: "utf8" });
  return ss.split("\n").find((l) => new RegExp(`:${port}\\b`).test(l)) || "";
}
async function fetchWithRetry(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      const text = await r.text();
      const headers = Object.fromEntries(r.headers.entries());
      return { status: r.status, text, headers };
    } catch { await sleep(150); }
  }
  throw new Error("fetch failed: " + url);
}
async function startServer(env) {
  const child = spawn(process.execPath, ["server.mjs"], { cwd: process.cwd(), env, stdio: ["ignore", "ignore", "ignore"] });
  await fetchWithRetry("http://127.0.0.1:" + (env.PORT || 8787) + "/healthz");
  return child;
}
async function stopServer(child) {
  child.kill("SIGTERM");
  await new Promise((r) => { child.once("exit", r); setTimeout(() => { try { child.kill("SIGKILL"); } catch {} r(); }, 1500); });
}
function noSecretInResponse(resp) {
  const hay = JSON.stringify(resp.headers) + resp.text;
  return secretValues.every((v) => !hay.includes(v));
}
function dashboardShape(d) {
  return {
    external_verified_matches: d.traction?.external_verified_matches,
    external_completed_attestations: d.traction?.external_completed_attestations,
    external_active_agent_grants: d.traction?.external_active_agent_grants,
    external_registered_testers: d.traction?.external_registered_testers,
    controlled_did: d.internal_controlled?.did,
    controlled_excluded: d.internal_controlled?.excluded_from_traction,
    contract_id: d.contract_id,
    contract_version: d.contract_version,
  };
}
function isHonestDashboard(s) {
  return s.external_verified_matches === 0 && s.external_completed_attestations === 0 && s.external_active_agent_grants === 0 && s.external_registered_testers === 0 && s.controlled_did === "did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1" && s.controlled_excluded === true && s.contract_id === 1345 && s.contract_version === "0.2.0";
}

try {
  const baseEnv = { ...process.env };
  delete baseEnv.HOST;
  // Hosted simulation: PORT set, no HOST -> 0.0.0.0. Spawn twice to prove restart stability.
  const hostedEnv = { ...baseEnv, PORT: "18799" };
  const hosted1 = await startServer(hostedEnv);
  const line1 = listenLine(18799);
  const h1 = await fetchWithRetry("http://127.0.0.1:18799/healthz");
  const d1 = await fetchWithRetry("http://127.0.0.1:18799/dashboard.json");
  const d1json = JSON.parse(d1.text);
  const shape1 = dashboardShape(d1json);
  const secrets1 = await fetchWithRetry("http://127.0.0.1:18799/.env");
  await stopServer(hosted1);
  out.server.hosted_port_18799_listen = line1.trim();
  out.server.hosted_default_host_0_0_0_0 = /0\.0\.0\.0:18799|\*:18799/.test(line1);
  out.server.healthz_status = h1.status;
  out.server.healthz_body = h1.text;
  out.server.healthz_no_secret = noSecretInResponse(h1);
  out.server.dotenv_http = secrets1.status;
  out.server.dashboard_shape = shape1;
  check("server.hosted_default_bind_0_0_0_0", out.server.hosted_default_host_0_0_0_0, line1.trim());
  check("server.healthz_200_ok", h1.status === 200 && h1.text === "ok", `status=${h1.status} body=${h1.text.slice(0, 20)}`);
  check("server.healthz_no_secret", out.server.healthz_no_secret === true);
  check("server.dotenv_not_served", secrets1.status === 404, `status=${secrets1.status}`);
  check("dashboard.static_honest_before_restart", isHonestDashboard(shape1), JSON.stringify(shape1));

  const hosted2 = await startServer(hostedEnv);
  const h2 = await fetchWithRetry("http://127.0.0.1:18799/healthz");
  const d2 = await fetchWithRetry("http://127.0.0.1:18799/dashboard.json");
  const d2json = JSON.parse(d2.text);
  const shape2 = dashboardShape(d2json);
  await stopServer(hosted2);
  out.dashboard_restart = { before: shape1, after: shape2, identical_after_restart: JSON.stringify(shape1) === JSON.stringify(shape2), healthz_after_restart: h2.status };
  check("dashboard.restart_stable_honest", out.dashboard_restart.identical_after_restart === true && isHonestDashboard(shape2) && h2.status === 200, JSON.stringify(shape2));

  // Local default simulation: no PORT, no HOST -> 127.0.0.1:8787.
  const localEnv = { ...baseEnv };
  delete localEnv.PORT;
  delete localEnv.HOST;
  const local = await startServer(localEnv);
  const lineLocal = listenLine(8787);
  const hLocal = await fetchWithRetry("http://127.0.0.1:8787/healthz");
  const dLocal = await fetchWithRetry("http://127.0.0.1:8787/dashboard.json");
  await stopServer(local);
  out.server.local_8787_listen = lineLocal.trim();
  out.server.local_default_host_127_0_0_1 = /127\.0\.0\.1:8787/.test(lineLocal);
  check("server.local_default_bind_127_0_0_1", out.server.local_default_host_127_0_0_1, lineLocal.trim());
  check("server.local_healthz_200", hLocal.status === 200 && hLocal.text === "ok", `status=${hLocal.status}`);
  check("dashboard.local_honest", isHonestDashboard(dashboardShape(JSON.parse(dLocal.text))));
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1000);
  console.error("FATAL", String(e?.message || e).slice(0, 300));
} finally {
  out.stamp_end = new Date().toISOString();
  out.ok = !out.fatal && Object.values(out.checks).every((c) => c.ok);
  await writeFile("evidence/render-readiness.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ written: "evidence/render-readiness.json", ok: out.ok, checks: Object.keys(out.checks).length, failed: Object.entries(out.checks).filter(([, v]) => !v.ok).map(([k]) => k), fatal: out.fatal || null }));
  if (!out.ok) process.exit(1);
}
