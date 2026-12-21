// Secret hygiene scan. Never prints secret values; only counts/relative paths.
import { readdir, readFile, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = process.cwd();
const SKIP_DIR_NAMES = new Set([".git", "node_modules", ".cache"]);
const SECRET_ENV_NAMES = ["T3N_API_KEY", "T3N_API_KEY_SPIKE", "AGENT_API_KEY"];

async function walk(dir, acc = []) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".env")) continue; // ignored secrets files are not scanned for their own values
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIR_NAMES.has(ent.name)) continue;
      if (path.relative(ROOT, p) === path.join("contract", "target")) continue;
      await walk(p, acc);
    } else if (ent.isFile()) {
      const st = await stat(p);
      if (st.size > 6 * 1024 * 1024) continue;
      acc.push(p);
    }
  }
  return acc;
}

export async function secretScan() {
  const secrets = {};
  for (const n of SECRET_ENV_NAMES) {
    const v = (process.env[n] || "").trim();
    if (v.length >= 8) secrets[n] = v;
  }
  const files = await walk(ROOT);
  const leaks = [];
  let scanned = 0;
  for (const file of files) {
    const buf = await readFile(file);
    if (buf.subarray(0, 2048).includes(0)) continue; // binary
    const text = buf.toString("utf8");
    scanned++;
    for (const [name, val] of Object.entries(secrets)) {
      if (text.includes(val)) leaks.push({ file: path.relative(ROOT, file), kind: `env:${name}` });
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) leaks.push({ file: path.relative(ROOT, file), kind: "private-key-pem" });
  }
  const envFiles = {};
  for (const f of [".env", ".env.spike"]) {
    try {
      const st = await stat(path.join(ROOT, f));
      envFiles[f] = { mode: (st.mode & 0o777).toString(8), tracked: false };
    } catch { envFiles[f] = null; }
  }
  for (const f of Object.keys(envFiles)) {
    try {
      const tracked = execFileSync("git", ["ls-files", f], { cwd: ROOT, encoding: "utf8" }).trim();
      if (envFiles[f]) envFiles[f].tracked = tracked.length > 0;
    } catch {}
  }
  let ignored = {};
  for (const f of [".env", ".env.spike"]) {
    try {
      execFileSync("git", ["check-ignore", "-q", f], { cwd: ROOT });
      ignored[f] = true;
    } catch { ignored[f] = false; }
  }
  const ok = leaks.length === 0 && Object.values(envFiles).every((e) => e && e.mode === "600" && e.tracked === false) && Object.values(ignored).every(Boolean);
  return {
    stamp: new Date().toISOString(),
    scanned_text_files: scanned,
    secrets_checked: Object.keys(secrets),
    leaks,
    env_files: envFiles,
    env_ignored: ignored,
    ok,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await secretScan();
  console.log(JSON.stringify(r, null, 2));
  if (!r.ok) process.exit(1);
}
