// Isolated proof for the traction ledger updater. Test events live only in /tmp
// and are never written to web/public/dashboard.json or web/dist.
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { computeTraction } from "./traction-ledger.mjs";

const read = async (p) => JSON.parse(await readFile(p, "utf8"));
const out = { stamp_start: new Date().toISOString(), checks: {}, measurements: {}, test_events_in_committed_dashboard: false, fatal: null };
const check = (name, cond, detail = "") => { out.checks[name] = Boolean(cond); if (detail) out.measurements[name] = detail; if (!cond) console.error("FAIL", name, typeof detail === "string" ? detail.slice(0, 200) : ""); };

try {
  const base = await read("web/public/dashboard.json");
  const realLedger = await read("evidence/traction-events.json");
  const baseline = computeTraction(realLedger);
  out.measurements.baseline = { external: baseline.traction, controlled: baseline.internal_controlled, counts_meta: baseline.counts_meta };
  check("baseline.external_all_zero_real", baseline.traction.external_verified_matches === 0 && baseline.traction.external_completed_attestations === 0 && baseline.traction.external_active_agent_grants === 0 && baseline.traction.external_registered_testers === 0);
  check("baseline.controlled_separate_excluded", baseline.internal_controlled.excluded_from_traction === true && baseline.internal_controlled.verified_matches === 1 && baseline.internal_controlled.completed_attestations === 1 && baseline.internal_controlled.active_agent_grants === 0);
  check("baseline.committed_dashboard_matches_ledger", JSON.stringify(base.traction) === JSON.stringify(baseline.traction) && base.internal_controlled.verified_matches === baseline.internal_controlled.verified_matches && base.internal_controlled.completed_attestations === baseline.internal_controlled.completed_attestations);

  const tmp = await mkdtemp(path.join(os.tmpdir(), "rtm-dashboard-test-"));
  const eventA = {
    action_id: "test-external-action-1",
    type: "verified_match",
    actor_did: "did:t3n:1111111111111111111111111111111111111111",
    counterparty_did: "did:t3n:2222222222222222222222222222222222222222",
    outcome: "accepted",
    evidence_ref: "tmp:test-only-fixture",
    synthetic_test_only: true,
  };
  const eventB = {
    action_id: "test-controlled-action-1",
    type: "verified_match",
    actor_did: realLedger.excluded_dids.controlled,
    counterparty_did: "did:t3n:3333333333333333333333333333333333333333",
    outcome: "accepted",
    evidence_ref: "tmp:test-only-fixture",
    synthetic_test_only: true,
  };
  const baseLedger = {
    schema: "traction-events.v1",
    test_only: true,
    note: "Isolated updater proof fixture. Not real traction and never committed.",
    excluded_dids: realLedger.excluded_dids,
  };
  const runUpdater = (name, events) => {
    const lf = path.join(tmp, `${name}-ledger.json`);
    const of = path.join(tmp, `${name}-dashboard.json`);
    return writeFile(lf, JSON.stringify({ ...baseLedger, events })).then(() => {
      const r = spawnSync(process.execPath, ["scripts/update-dashboard.mjs", "--ledger", lf, "--base", "web/public/dashboard.json", "--out", of, "--dist-out", "", "--mode", "test", "--generated-at", "2026-12-21T00:00:00.000Z"], { encoding: "utf8" });
      return { r, of, lf };
    });
  };
  const first = await runUpdater("step1", [...realLedger.events, eventA]);
  check("updater.exit_zero", first.r.status === 0, (first.r.stderr || "").slice(0, 200));
  const updated1 = await read(first.of);
  out.measurements.after_one_external_test_action = { external: updated1.traction, controlled: updated1.internal_controlled, counts_meta: updated1.traction_counts };
  check("after_one_external_test_action.external_verified_matches_incremented", baseline.traction.external_verified_matches === 0 && updated1.traction.external_verified_matches === 1, `before=${baseline.traction.external_verified_matches} after=${updated1.traction.external_verified_matches}`);
  check("after_one_external_test_action.other_external_counts_zero", updated1.traction.external_completed_attestations === 0 && updated1.traction.external_active_agent_grants === 0 && updated1.traction.external_registered_testers === 0);
  check("after_one_external_test_action.controlled_still_1_excluded", updated1.internal_controlled.excluded_from_traction === true && updated1.internal_controlled.verified_matches === 1);

  const second = await runUpdater("step2", [...realLedger.events, eventA, eventB]);
  check("updater_step2.exit_zero", second.r.status === 0, (second.r.stderr || "").slice(0, 200));
  const updated = await read(second.of);
  const ledgerFile = second.lf;
  const outFile = second.of;
  out.measurements.after_controlled_did_test_action = { external: updated.traction, controlled: updated.internal_controlled, counts_meta: updated.traction_counts };
  check("after_controlled_did_test_action.external_stays_1", updated.traction.external_verified_matches === 1, `external=${updated.traction.external_verified_matches}`);
  check("after_controlled_did_test_action.controlled_2_still_excluded", updated.internal_controlled.excluded_from_traction === true && updated.internal_controlled.verified_matches === 2, `controlled=${updated.internal_controlled.verified_matches}`);

  const badRun = spawnSync(process.execPath, ["scripts/update-dashboard.mjs", "--ledger", ledgerFile, "--base", "web/public/dashboard.json", "--out", outFile, "--dist-out", "", "--mode", "commit"], { encoding: "utf8" });
  check("test_only_ledger_refused_in_commit_mode", badRun.status !== 0 && /test_only ledger refused/.test(badRun.stderr || ""), (badRun.stderr || "").slice(0, 120));

  const syntheticLedgerFile = path.join(tmp, "synthetic-event-ledger.json");
  await writeFile(syntheticLedgerFile, JSON.stringify({ ...baseLedger, test_only: false, events: [{ ...eventA, evidence_ref: "evidence/ui-e2e-final.json" }] }));
  const syntheticRun = spawnSync(process.execPath, ["scripts/update-dashboard.mjs", "--ledger", syntheticLedgerFile, "--base", "web/public/dashboard.json", "--out", path.join(tmp, "synthetic-out.json"), "--dist-out", "", "--mode", "commit"], { encoding: "utf8" });
  check("commit_refuses_synthetic_per_event", syntheticRun.status !== 0 && /synthetic or test_only event refused/.test(syntheticRun.stderr || ""), (syntheticRun.stderr || "").slice(0, 120));

  const escapeLedgerFile = path.join(tmp, "escape-ledger.json");
  await writeFile(escapeLedgerFile, JSON.stringify({ ...baseLedger, test_only: false, events: [{ ...eventA, synthetic_test_only: false, evidence_ref: "../README.md" }] }));
  const escapeRun = spawnSync(process.execPath, ["scripts/update-dashboard.mjs", "--ledger", escapeLedgerFile, "--base", "web/public/dashboard.json", "--out", path.join(tmp, "escape-out.json"), "--dist-out", "", "--mode", "commit"], { encoding: "utf8" });
  check("commit_refuses_evidence_ref_outside_evidence", escapeRun.status !== 0 && /outside-evidence|invalid evidence files/.test(escapeRun.stderr || ""), (escapeRun.stderr || "").slice(0, 120));

  const after = await read("web/public/dashboard.json");
  const tmpText = await readFile(outFile, "utf8");
  out.test_events_in_committed_dashboard = JSON.stringify(after).includes("test-external-action-1") || JSON.stringify(after).includes("did:t3n:1111111111111111111111111111111111111111");
  check("committed_dashboard_unchanged_after_test", JSON.stringify(after.traction) === JSON.stringify(base.traction) && after.generated_at === base.generated_at && out.test_events_in_committed_dashboard === false);
  check("updater_output_only_in_tmp", tmpText.includes('"external_verified_matches": 1') && path.dirname(outFile).startsWith(os.tmpdir()));
  let distUntouched = true;
  try {
    const dist = await read("web/dist/dashboard.json");
    distUntouched = dist.generated_at !== "2026-12-21T00:00:00.000Z" && dist.traction.external_verified_matches === baseline.traction.external_verified_matches;
  } catch { distUntouched = true; }
  check("updater_does_not_touch_web_dist", distUntouched === true);
  out.checks.all_ok = Object.values(out.checks).every(Boolean);
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 300));
} finally {
  out.stamp_end = new Date().toISOString();
  out.ok = !out.fatal && Object.values(out.checks).every(Boolean);
  await writeFile("evidence/dashboard-update-test.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ written: "evidence/dashboard-update-test.json", ok: out.ok, checks: Object.keys(out.checks).length, failed: Object.entries(out.checks).filter(([, v]) => !v).map(([k]) => k), fatal: out.fatal || null }));
  if (!out.ok) process.exit(1);
}
