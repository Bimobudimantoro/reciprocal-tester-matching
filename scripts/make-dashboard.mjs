// Build honest public aggregate dashboard + cost evidence from measured runs.
// External traction counts are numeric 0. Controlled DID is separate and excluded.
import { readFile, writeFile, mkdir } from "fs/promises";

const read = async (p) => JSON.parse(await readFile(p, "utf8"));
const ev = await read("evidence/ui-e2e-final.json");
const dep = await read("evidence/deploy-v0.2.json");
const depOld = await read("evidence/deploy-contract.json");
const CR = 1_000_000;
const cost = (base) => Number((Math.abs(base) / CR).toFixed(6));
const group = (pred) => ev.steps.filter((s) => pred(s.label)).map((s) => ({ label: s.label, actor: s.actor, credits: cost(s.delta_base), ok: s.ok }));

const measured = {
  store_profile: group((l) => /store_profile|restore_profile/.test(l)),
  match_check_nonmatch: group((l) => l === "initial:match_check_nonmatch"),
  match_check_reciprocal_match: group((l) => l === "initial:match_check_reciprocal_match"),
  list_testers: group((l) => /list_testers/.test(l)),
  my_matches: group((l) => /refresh_matches/.test(l)),
  agent_grant: group((l) => /grant_agent_match_check_7d/.test(l)),
  agent_revoke: group((l) => /revoke_agent_grant/.test(l)),
  consent: group((l) => /consent_a_one_sided|consent_b_second/.test(l)),
  share_contact_success: group((l) => /share_[ab]_encrypted_contact/.test(l)),
  share_contact_before_mutual_consent_rejected: group((l) => /share_b_before_mutual_consent_negative/.test(l)),
  get_share_before_consent_unavailable: group((l) => /reveal_before_consent_negative/.test(l)),
  get_share_available_reveal: group((l) => /reveal_[ab]_peer_contact/.test(l)),
  attest: group((l) => /attest_/.test(l)),
  cooldown_negative: group((l) => /cooldown_negative/.test(l)),
};
const sum = (arr) => Number(arr.reduce((a, b) => a + b.credits, 0).toFixed(6));
const avg = (arr) => Number((sum(arr) / arr.length).toFixed(6));
const summary = {
  store_profile: { n: measured.store_profile.length, avg_credits: avg(measured.store_profile), min_credits: Math.min(...measured.store_profile.map((x) => x.credits)), max_credits: Math.max(...measured.store_profile.map((x) => x.credits)) },
  match_check_nonmatch: { n: 1, credits: sum(measured.match_check_nonmatch) },
  match_check_reciprocal_match: { n: 1, credits: sum(measured.match_check_reciprocal_match) },
  list_testers: { n: measured.list_testers.length, credits: sum(measured.list_testers) },
  my_matches: { n: measured.my_matches.length, credits: sum(measured.my_matches) },
  agent_grant_7d: { n: 1, credits: sum(measured.agent_grant) },
  agent_revoke: { n: 1, credits: sum(measured.agent_revoke) },
  consent: { n: measured.consent.length, avg_credits: avg(measured.consent), min_credits: Math.min(...measured.consent.map((x) => x.credits)), max_credits: Math.max(...measured.consent.map((x) => x.credits)) },
  share_contact_success: { n: measured.share_contact_success.length, avg_credits: avg(measured.share_contact_success) },
  share_contact_rejected_before_consent: { n: measured.share_contact_before_mutual_consent_rejected.length, credits: sum(measured.share_contact_before_mutual_consent_rejected) },
  get_share_unavailable: { n: measured.get_share_before_consent_unavailable.length, credits: sum(measured.get_share_before_consent_unavailable) },
  get_share_available_reveal: { n: measured.get_share_available_reveal.length, avg_credits: avg(measured.get_share_available_reveal) },
  attest: { n: measured.attest.length, avg_credits: avg(measured.attest) },
  cooldown_rejected: { n: measured.cooldown_negative.length, credits: sum(measured.cooldown_negative) },
  owner_entryGet_each: { n: 3, avg_credits: Number((cost(ev.owner_read.reads_delta_base) / 3).toFixed(6)), total_3_reads_credits: cost(ev.owner_read.reads_delta_base) },
  node_session_auth_owner_read: { n: 1, credits: cost(ev.owner_read.auth_delta_base) },
  deploy_v0_2_register: { n: 1, credits: cost(dep.steps[0].delta_base) },
  deploy_v0_2_map_acl_update: { n: 1, credits: cost(dep.steps[1].delta_base) },
  deploy_v0_1_register: { n: 1, credits: cost(depOld.steps[0].delta_base) },
  deploy_v0_1_map_create: { n: 1, credits: cost(depOld.steps[1].delta_base) },
};
summary.deploy_v0_2_total = { credits: Number((summary.deploy_v0_2_register.credits + summary.deploy_v0_2_map_acl_update.credits).toFixed(6)) };
summary.deploy_all_measured_total = { credits: Number((summary.deploy_v0_2_total.credits + summary.deploy_v0_1_register.credits + summary.deploy_v0_1_map_create.credits).toFixed(6)) };
summary.e2e_browser_total = { credits: Number((cost(ev.balances.start.controlled - ev.balances.browser_end.controlled) + cost(ev.balances.start.tenant - ev.balances.browser_end.tenant)).toFixed(6)) };
summary.e2e_owner_read_total = { credits: Number((cost(ev.owner_read.auth_delta_base) + cost(ev.owner_read.reads_delta_base)).toFixed(6)) };

// 25-DID pilot projection. Assumptions are explicit and conservative (uses high/avg measured values).
const s = summary;
const perTesterLow = 30.0842 + s.store_profile.min_credits + s.match_check_nonmatch.credits + s.match_check_reciprocal_match.credits; // auth ~30.0842 from earlier browser probe, 2 paid checks, negative cooldown free
const perTesterHigh = s.node_session_auth_owner_read.credits + s.store_profile.max_credits + s.match_check_nonmatch.credits + s.match_check_reciprocal_match.credits;
const pairLow = 2 * (s.consent.min_credits + s.share_contact_success.avg_credits + s.get_share_available_reveal.avg_credits + 200.213049);
const pairHigh = 2 * (s.consent.max_credits + s.share_contact_success.avg_credits + s.get_share_available_reveal.avg_credits + 200.219879);
const grantPair = s.agent_grant_7d.credits + s.agent_revoke.credits;
const pairs = 10;
const projection = {
  assumptions: {
    dids: 25,
    model: "25 tester DIDs. Each: 1 session auth, 1 store, 2 paid match_checks (1 non-match + 1 match) + 1 free cooldown rejection. 10 disjoint successful pairs among the 25 DIDs; each pair both sides consent, share, reveal, and attest. Owner reads excluded from per-tester cost.",
    auth_low_credits: 30.0842,
    auth_high_credits: s.node_session_auth_owner_read.credits,
    successful_pairs: pairs,
    optional_agent_grant_revoke_per_tester_credits: Number(grantPair.toFixed(6)),
    excluded: "One-time deploy costs (measured separately), owner entryGet reads, duplicate attestations, failed/rejected calls, and any agent top-up (forbidden; agent had insufficient_credit).",
  },
  per_tester_low_credits: Number(perTesterLow.toFixed(6)),
  per_tester_high_credits: Number(perTesterHigh.toFixed(6)),
  testers_total_low_credits: Number((perTesterLow * 25).toFixed(6)),
  testers_total_high_credits: Number((perTesterHigh * 25).toFixed(6)),
  per_pair_low_credits: Number(pairLow.toFixed(6)),
  per_pair_high_credits: Number(pairHigh.toFixed(6)),
  pairs_total_low_credits: Number((pairLow * pairs).toFixed(6)),
  pairs_total_high_credits: Number((pairHigh * pairs).toFixed(6)),
  total_no_agent_grants_low_credits: Number((perTesterLow * 25 + pairLow * pairs).toFixed(6)),
  total_no_agent_grants_high_credits: Number((perTesterHigh * 25 + pairHigh * pairs).toFixed(6)),
  optional_all_25_grant_revoke_credits: Number((grantPair * 25).toFixed(6)),
  total_with_25_grant_revoke_low_credits: Number((perTesterLow * 25 + pairLow * pairs + grantPair * 25).toFixed(6)),
  total_with_25_grant_revoke_high_credits: Number((perTesterHigh * 25 + pairHigh * pairs + grantPair * 25).toFixed(6)),
  add_one_time_deploy_measured_credits: s.deploy_all_measured_total.credits,
};

const dashboard = {
  generated_at: new Date().toISOString(),
  network: "testnet",
  contract: ev.contract,
  contract_version: ev.contract_version,
  contract_id: dep.contract_id,
  map: "tester_v1",
  traction: {
    external_verified_matches: 0,
    external_completed_attestations: 0,
    external_active_agent_grants: 0,
    external_registered_testers: 0,
    note: "External counts are honestly 0. No external users have been onboarded, contacted, or counted. Controlled DID evidence is shown separately and excluded from traction.",
  },
  internal_controlled: {
    did: ev.identities.a_controlled.did,
    excluded_from_traction: true,
    role: "controlled DID used only for testnet e2e",
    verified_matches: 1,
    completed_attestations: 1,
    active_agent_grants: 0,
    note: "Controlled evidence is separate from traction and is never counted as external traction.",
  },
  internal_tenant: {
    did: ev.identities.b_tenant.did,
    excluded_from_traction: true,
    role: "internal operator/tenant DID used for e2e",
  },
  measurement_notes: [
    "External traction counts are numeric 0 and operator-observed; there is no external user activity to count.",
    "The contract cannot trustlessly distinguish external vs controlled/tenant DIDs; separation is enforced by identity policy and evidence.",
    "Contract state does not expose a trustless global grant count; grant status is read per member via getMemberDelegation and recorded in evidence. Active grants shown for controlled/tenant are 0 after revoke.",
    "Testnet credits are not money. Costs vary per call; use ranges in evidence/cost-projection.json.",
  ],
  cost_credits: { measured_summary: summary, projection_25_did: projection },
  evidence: {
    deploy_v0_2: "evidence/deploy-v0.2.json",
    deploy_v0_1: "evidence/deploy-contract.json",
    e2e: "evidence/ui-e2e-final.json",
    cost_projection: "evidence/cost-projection.json",
  },
};

await mkdir("web/public", { recursive: true });
await mkdir("web/dist", { recursive: true });
await writeFile("web/public/dashboard.json", JSON.stringify(dashboard, null, 2));
await writeFile("web/dist/dashboard.json", JSON.stringify(dashboard, null, 2));
await writeFile("evidence/cost-projection.json", JSON.stringify({ measured, summary, projection }, null, 2));
console.log(JSON.stringify({ dashboard: "web/public/dashboard.json", external: dashboard.traction, controlled: dashboard.internal_controlled, projection: { no_grants_low: projection.total_no_agent_grants_low_credits, no_grants_high: projection.total_no_agent_grants_high_credits, with_grants_low: projection.total_with_25_grant_revoke_low_credits, with_grants_high: projection.total_with_25_grant_revoke_high_credits } }));
