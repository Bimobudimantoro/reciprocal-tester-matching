// Local acceptance checks over evidence, dashboard, and secret hygiene.
// Does not call T3N; no credits are spent.
import { readFile, writeFile } from "node:fs/promises";
import { secretScan } from "./secret-scan.mjs";
import { computeTraction } from "./traction-ledger.mjs";

const read = async (p) => JSON.parse(await readFile(p, "utf8"));
const checks = [];
const check = (name, cond, detail = "") => { checks.push({ name, ok: Boolean(cond), detail }); if (!cond) console.error("FAIL", name, detail); };

const final = await read("evidence/ui-e2e-final.json");
const dash = await read("web/public/dashboard.json");
const dashUi = await read("evidence/dashboard-ui-check.json");
const dep = await read("evidence/deploy-v0.2.json");
const cost = await read("evidence/cost-projection.json");
const live = await read("evidence/live-ui-check.json");
const keySec = await read("evidence/key-security-test.json");
const proxyAudit = await read("evidence/proxy-audit.json");
const dashUpdate = await read("evidence/dashboard-update-test.json");
const tractionLedger = await read("evidence/traction-events.json");
const renderReady = await read("evidence/render-readiness.json");
const uiAudit = await read("evidence/ui-audit.json");
const glitch = await read("evidence/glitch-audit.json");
const xssAudit = await read("evidence/xss-audit.json");

const a = final.assertions;
check("e2e.all_required_assertions", a.all_required === true);
check("e2e.reciprocal_match", a.reciprocal_match === true);
check("e2e.non_match_no_peer_data", a.non_match_no_peer_data === true);
check("e2e.peer_public_key_in_match_check", a.peer_public_key_in_match_check === true);
check("e2e.peer_public_key_in_my_matches", a.peer_public_key_in_my_matches === true);
check("e2e.cooldown_enforced", a.cooldown_enforced === true);
check("e2e.grant_exactly_match_check_7d", a.grant_exactly_match_check_7d === true);
check("e2e.agent_store_denied", a.agent_store_denied === true);
check("e2e.revoke_denies_agent", a.revoke_denies_agent === true);
check("e2e.reveal_blocked_before_consent", a.reveal_blocked_before_consent === true);
check("e2e.share_requires_mutual_consent", a.share_requires_mutual_consent === true);
check("e2e.attest_requires_two_parties_and_idempotent", a.attest_requires_two_parties_and_idempotent === true);
check("e2e.duplicate_attest_idempotent", a.duplicate_attest_idempotent === true);
check("e2e.a_sees_completed", a.a_sees_completed === true);
check("e2e.owner_entryGet_ciphertext_only", a.owner_entryGet_ciphertext_only === true);
check("e2e.reveal_a_synthetic_contact", String(a.reveal_a).includes("tenant-b@example.invalid"));
check("e2e.reveal_b_synthetic_contact", String(a.reveal_b).includes("controlled-a@example.invalid"));

const own = final.owner_read;
check("owner.profile_no_plaintext", own.profile.contains_plaintext_contact === false);
check("owner.share_b_to_a_no_plaintext", own.share_b_to_a.contains_plaintext_contact === false && own.share_b_to_a.starts_with_v1 === true && own.share_b_to_a.equals_a_get_share_ciphertext === true);
check("owner.share_a_to_b_no_plaintext", own.share_a_to_b.contains_plaintext_contact === false && own.share_a_to_b.starts_with_v1 === true && own.share_a_to_b.equals_b_get_share_ciphertext === true);
check("owner.reads_metered", own.reads_delta_base < 0 && own.auth_delta_base < 0);

const negLabels = new Set(final.negatives.map((n) => n.label));
check("neg.agent_no_grant_403", final.negatives.some((n) => n.label === "agent_match_check_no_grant_initial" && n.error?.status === 403));
check("neg.agent_store_403", final.negatives.some((n) => n.label === "agent_store_not_granted" && n.error?.status === 403));
check("neg.agent_after_revoke_403", final.negatives.some((n) => n.label === "agent_match_check_after_revoke" && n.error?.status === 403));
check("neg.agent_with_grant_insufficient_credit", final.negatives.some((n) => n.label === "agent_match_check_with_grant_no_topup" && n.error?.reason === "insufficient_credit"));
check("neg.unique_labels", negLabels.size === final.negatives.length);

check("deploy.contract_id_1345", dep.contract_id === 1345 && dep.contract_version === "0.2.0");
check("deploy.balance_snapshots", dep.steps.every((s) => typeof s.before_base === "number" && typeof s.after_base === "number" && s.delta_base < 0));
check("deploy.no_new_org_agent", dep.org_did === "did:t3n:acc86373c6e14e4c664e91122af9449ba47666ac" && dep.agent_did === "did:t3n:a452b8ca31565c3a286c011b74e4c55ae3f2a1d8");

check("dashboard.external_zeros_numeric", dash.traction.external_verified_matches === 0 && dash.traction.external_completed_attestations === 0 && dash.traction.external_active_agent_grants === 0 && dash.traction.external_registered_testers === 0);
check("dashboard.controlled_separate_excluded", dash.internal_controlled.did === "did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1" && dash.internal_controlled.excluded_from_traction === true);
check("dashboard.controlled_counts", dash.internal_controlled.verified_matches === 1 && dash.internal_controlled.completed_attestations === 1);
check("dashboard.ui_checks", dashUi.checks.all_ok === true && dashUi.checks.dashboard_external_zeros === true && dashUi.checks.controlled_separate_excluded === true && dashUi.checks.storage_contains_key === false && dashUi.checks.origin_only_requests === true && dashUi.checks.dashboard_updated_visible === true && dashUi.checks.cost_rounded_in_card === true && dashUi.checks.raw_json_keeps_precision === true);

check("keysec.all_checks", keySec.ok === true && keySec.checks.all_ok === true && keySec.synthetic_only === true && keySec.canary_values_stored_in_evidence === false);
check("keysec.local_format_gate_no_network", keySec.checks["format_invalid.no_network_requests"] === true && keySec.checks["format_invalid.friendly_format_error"] === true && keySec.checks["format_invalid.key_field_cleared"] === true && keySec.checks["format_invalid.aria_invalid_true"] === true && keySec.checks["format_invalid.live_region_announces"] === true);
check("keysec.friendly_distinct_errors", keySec.checks["auth_rejected.friendly_auth_error"] === true && keySec.checks["network_failure.friendly_network_error"] === true && keySec.checks.errors_are_distinct_format_network_auth === true);
check("keysec.clear_on_success_and_failure", keySec.checks["format_invalid.key_field_cleared"] === true && keySec.checks["auth_rejected.key_field_cleared"] === true && keySec.checks["network_failure.key_field_cleared"] === true && keySec.checks["sdk_error_scrub.key_field_cleared"] === true && keySec.checks["typing_clears_old_format_error"] === true && keySec.checks["typing_clears_old_auth_error"] === true && keySec.checks["typing_clears_old_sdk_error"] === true);
check("keysec.sdk_error_scrub_no_fragments", keySec.checks["sdk_error_scrub.friendly_auth_error_shown"] === true && keySec.checks["sdk_error_scrub.logged_error_has_redaction_marker"] === true && keySec.checks["sdk_error_scrub.logged_error_no_key_fragment_prefix_suffix"] === true && keySec.checks["sdk_error_scrub.logged_error_no_length_or_hash"] === true && keySec.checks["sdk_error_scrub.canary_not_in_dom_url_storage_network_console_server"] === true);
check("keysec.canary_never_anywhere", keySec.checks["canary_never_anywhere_full_run"] === true && keySec.checks["auth_rejected.canary_not_in_dom"] === true && keySec.checks["auth_rejected.canary_not_in_url_storage"] === true && keySec.checks["auth_rejected.canary_not_in_network_payload_to_server"] === true && keySec.checks["auth_rejected.canary_not_in_console_or_page_errors"] === true && keySec.checks["auth_rejected.canary_not_in_server_logs"] === true && keySec.checks["auth_rejected.canary_not_in_app_events"] === true);
check("keysec.proxy_signed_requests_not_key", keySec.checks["auth_rejected.signed_requests_reached_server"] === true && keySec.checks["auth_rejected.request_is_rpc_signed_payload_not_key"] === true && keySec.checks["server_audit.no_secret_env_names"] === true && keySec.checks["server_audit.proxy_t3n_signed_forwarding"] === true && keySec.checks["server_logs_empty_no_secret_or_canary"] === true);

check("live.ui_checks", live.checks.all_ok === true && String(live.base_url).includes("trycloudflare.com") && live.checks.storage_contains_key === false && live.checks.origin_only_requests === true && live.checks.dashboard_external_zeros === true);
check("cost.projection_positive", cost.projection.total_no_agent_grants_low_credits > 0 && cost.projection.total_no_agent_grants_high_credits > cost.projection.total_no_agent_grants_low_credits && cost.projection.total_with_25_grant_revoke_high_credits > cost.projection.total_with_25_grant_revoke_low_credits);
check("cost.owner_reads_measured", cost.summary.owner_entryGet_each.total_3_reads_credits > 0 && cost.summary.e2e_browser_total.credits > 0);

const derived = computeTraction(tractionLedger);
check("dashboard.update_mechanism_evidence", dashUpdate.ok === true && dashUpdate.checks.all_ok === true && dashUpdate.test_events_in_committed_dashboard === false && dashUpdate.checks["after_one_external_test_action.external_verified_matches_incremented"] === true && dashUpdate.checks["after_controlled_did_test_action.external_stays_1"] === true && dashUpdate.checks["after_controlled_did_test_action.controlled_2_still_excluded"] === true && dashUpdate.checks["commit_refuses_synthetic_per_event"] === true && dashUpdate.checks["commit_refuses_evidence_ref_outside_evidence"] === true);
check("dashboard.matches_traction_ledger", JSON.stringify(dash.traction) === JSON.stringify(derived.traction) && dash.internal_controlled.verified_matches === derived.internal_controlled.verified_matches && dash.internal_controlled.completed_attestations === derived.internal_controlled.completed_attestations && dash.internal_controlled.excluded_from_traction === true && dash.traction_counts?.ledger_schema === "traction-events.v1");
check("proxy.audit_all_checks", proxyAudit.ok === true && proxyAudit.checks.all_ok === true && proxyAudit.checks["allowlist.exact_sdk_methods_paths"] === true && proxyAudit.checks["headers.no_cookie_or_authorization_forwarded"] === true && proxyAudit.checks["headers.no_set_cookie_forwarded"] === true && proxyAudit.checks["body.oversize_413"] === true && proxyAudit.checks["rate_limit.total_429_after_limit"] === true && proxyAudit.checks["rate_limit.post_429_after_limit"] === true && proxyAudit.checks["server.no_stdout_or_stderr_logs"] === true);
check("render.node24_autodeploy_health", renderReady.ok === true && renderReady.checks["node_version.exact_24_24_0"]?.ok === true && renderReady.checks["render.yaml.node_version_pinned"]?.ok === true && renderReady.checks["render.yaml.auto_deploy_enabled"]?.ok === true && renderReady.checks["server.healthz_200_ok"]?.ok === true);
check("ui.four_viewports_evidence", uiAudit.checks.all_ok === true && uiAudit.checks.all_viewports_zero_overflow === true && uiAudit.checks.all_viewports_buttons_min_44 === true && uiAudit.checks.hero_two_files_and_redaction === true && uiAudit.checks.raw_json_all_viewports === true && uiAudit.checks.screenshot_count === true && Object.keys(uiAudit.viewports).join(",") === "mobile360,mobile390,desktop1440,desktop1920");
check("glitch.all_checks", glitch.ok === true && glitch.checks.all_ok === true && glitch.checks["refresh_mid_connecting.clean_reset"] === true && glitch.checks["double_click.all_paid_buttons_invoked_once"] === true && glitch.checks["back_forward.restores_pages"] === true && glitch.checks["second_tab.independent_clean"] === true && glitch.checks["slow_network.busy_locks_ui_then_connects"] === true && glitch.checks["upstream_timeout.friendly_network_error"] === true && glitch.checks["dashboard_failure.honest_error_panel"] === true && glitch.checks["unregistered_key.friendly_auth_error_cleared"] === true);
check("xss.audit_all_checks", xssAudit.ok === true && xssAudit.checks.all_ok === true && xssAudit.checks["static.no_unescaped_html_interpolation"] === true && xssAudit.checks["dynamic.dashboard_xss_escaped"] === true && xssAudit.checks["dynamic.tester_list_xss_escaped"] === true && xssAudit.checks["dynamic.check_result_xss_escaped"] === true && xssAudit.checks["dynamic.matches_xss_escaped"] === true && xssAudit.checks["dynamic.error_paths_scrub_key"] === true && xssAudit.checks["dynamic.canary_not_in_dom_url_storage_events"] === true && xssAudit.checks["dynamic.canary_not_in_network_payload_or_url"] === true && xssAudit.checks["dynamic.canary_not_in_console_or_page_errors"] === true && xssAudit.checks["dynamic.canary_not_in_server_logs"] === true && xssAudit.canary_values_stored_in_evidence === false);

const scan = await secretScan();
check("secret_scan.ok", scan.ok === true, JSON.stringify({ leaks: scan.leaks, env_files: scan.env_files, ignored: scan.env_ignored }));

const out = { stamp: new Date().toISOString(), ok: checks.every((c) => c.ok), passed: checks.filter((c) => c.ok).length, total: checks.length, checks, secret_scan: scan };
await writeFile("evidence/verify-evidence.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify({ ok: out.ok, passed: out.passed, total: out.total, secret_scan_ok: scan.ok, leaks: scan.leaks.length }));
if (!out.ok) process.exit(1);
