// Recompute external/controlled traction counts from evidence/traction-events.json.
// Does not call T3N, does not fabricate events, and never changes cost tables.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { computeTraction } from "./traction-ledger.mjs";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const ledgerPath = arg("--ledger", "evidence/traction-events.json");
const basePath = arg("--base", "web/public/dashboard.json");
const outPath = arg("--out", "web/public/dashboard.json");
const distOut = arg("--dist-out", "web/dist/dashboard.json");
const mode = arg("--mode", "commit");

const [ledger, baseRaw] = await Promise.all([
  readFile(ledgerPath, "utf8").then(JSON.parse),
  readFile(basePath, "utf8").then(JSON.parse),
]);
if (ledger.test_only === true && mode !== "test") {
  throw new Error("test_only ledger refused in commit mode");
}
const counts = computeTraction(ledger);
if (mode === "commit") {
  if (ledger.events.some((e) => e.synthetic_test_only === true || e.test_only === true)) {
    throw new Error("synthetic or test_only event refused in commit mode");
  }
  const badRefs = [];
  for (const e of ledger.events) {
    const ref = path.resolve(e.evidence_ref);
    const evidenceRoot = path.resolve("evidence");
    if (!ref.startsWith(evidenceRoot + path.sep) || ref.includes(`${path.sep}..${path.sep}`)) {
      badRefs.push(`${e.action_id}:outside-evidence`);
      continue;
    }
    try {
      const text = await readFile(ref, "utf8");
      if (!text.length) badRefs.push(`${e.action_id}:empty`);
    } catch {
      badRefs.push(`${e.action_id}:missing`);
    }
  }
  if (badRefs.length) throw new Error(`ledger events reference invalid evidence files: ${badRefs.join(",")}`);
}
const next = {
  ...baseRaw,
  generated_at: arg("--generated-at", new Date().toISOString()),
  traction: counts.traction,
  internal_controlled: {
    ...(baseRaw.internal_controlled || {}),
    ...counts.internal_controlled,
  },
  traction_counts: counts.counts_meta,
};
next.evidence = { ...(next.evidence || {}), traction_ledger: ledgerPath };
const text = JSON.stringify(next, null, 2) + "\n";
for (const target of [outPath, distOut].filter(Boolean)) {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
}
console.log(JSON.stringify({
  ledger: ledgerPath,
  mode,
  external: counts.traction,
  controlled: { ...counts.internal_controlled, did: next.internal_controlled.did },
  events: counts.counts_meta,
  written: [outPath, distOut].filter(Boolean),
}));
