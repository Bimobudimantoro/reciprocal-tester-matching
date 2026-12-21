// Real browser end-to-end proof against the local no-log proxy + T3N testnet.
// A = controlled DID (excluded from traction), B = tenant DID (internal, excluded).
// No keys are printed or written to evidence. No fundAgent/top-up/new org/agent.
import { writeFile, mkdir } from "fs/promises";

const PW = process.env.PLAYWRIGHT_MODULE || "/tmp/opencode/browser-test/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const {
  T3nClient, setEnvironment, loadWasmComponent, resolveTrustAnchor,
  eth_get_address, metamask_sign, createEthAuthInput, TenantClient,
  getNodeUrl, invoke, InvokeError, getContractVersion, formatTokens,
} = await import("@terminal3/t3n-sdk");

const BASE = process.env.E2E_BASE || "http://127.0.0.1:8787";
const TENANT_DID = "did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77";
const CONTROLLED_DID = "did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1";
const AGENT_DID = "did:t3n:a452b8ca31565c3a286c011b74e4c55ae3f2a1d8";
const CONTRACT = `z:${TENANT_DID.slice("did:t3n:".length)}:tester`;
const VERSION = "0.2.0";
const KEY_A = process.env.T3N_API_KEY_SPIKE;
const KEY_B = process.env.T3N_API_KEY;
const AGENT_KEY = process.env.AGENT_API_KEY;
if (!KEY_A || !KEY_B || !AGENT_KEY) throw new Error("missing required env keys (values not shown)");

const ev = {
  stamp_start: new Date().toISOString(), base_url: BASE, network: "testnet",
  contract: CONTRACT, contract_version: VERSION, agent_did: AGENT_DID,
  identities: {
    a_controlled: { did: CONTROLLED_DID, role: "controlled_excluded_from_traction" },
    b_tenant: { did: TENANT_DID, role: "tenant_internal_excluded_from_traction" },
  },
  balances: {}, steps: [], negatives: [], owner_read: {}, assertions: {}, console_errors: [],
};

const launchOpts = { headless: true, executablePath: process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome", args: ["--no-sandbox"] };
const browser = await chromium.launch(launchOpts);
const ctxA = await browser.newContext();
const ctxB = await browser.newContext();
const pageA = await ctxA.newPage();
const pageB = await ctxB.newPage();
for (const [name, page] of [["A", pageA], ["B", pageB]]) {
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon|404 \(Not Found\)/.test(m.text())) ev.console_errors.push({ page: name, text: m.text().slice(0, 200) });
  });
  page.on("pageerror", (e) => ev.console_errors.push({ page: name, text: "pageerror: " + String(e).slice(0, 200) }));
}

const q = (page, testid) => page.locator(`[data-testid="${testid}"]`);
async function waitIdle(page) {
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="btn-matches"]');
    return b && !b.disabled;
  }, null, { timeout: 90000 });
  await page.waitForTimeout(80);
}
async function bal(page) {
  const t = await q(page, "balance").textContent();
  const m = String(t).match(/\((\d+) base units\)/);
  if (!m) throw new Error("balance not readable: " + String(t).slice(0, 80));
  return Number(m[1]);
}
async function evCount(page) { return await page.evaluate(() => (window.__appEvents || []).length); }
async function waitNewEvent(page, fn, before) {
  await page.waitForFunction(({ fn, before }) => (window.__appEvents || []).slice(before).some((e) => e.fn === fn), { fn, before }, { timeout: 90000 });
}
async function eventSince(page, fn, before) {
  return await page.evaluate(({ fn, before }) => {
    const arr = (window.__appEvents || []).slice(before).filter((e) => e.fn === fn);
    return arr.length ? arr[arr.length - 1] : null;
  }, { fn, before });
}
async function connect(page, key) {
  await page.goto(BASE + "/", { waitUntil: "load" });
  await q(page, "key-input").fill(key);
  await q(page, "btn-connect").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="auth-status"]')?.textContent?.includes("Connected as"), null, { timeout: 90000 });
  await waitIdle(page);
}
async function step(label, actor, page, clickFn, eventName) {
  await waitIdle(page);
  const before = await bal(page);
  const c0 = await evCount(page);
  await clickFn();
  await waitNewEvent(page, eventName, c0);
  await waitIdle(page);
  const after = await bal(page);
  const e = await eventSince(page, eventName, c0);
  const rec = { label, actor, before_base: before, after_base: after, delta_base: after - before, ok: e?.ok, event: e };
  ev.steps.push(rec);
  console.log(JSON.stringify({ step: label, actor, ok: rec.ok, delta_base: rec.delta_base }));
  return rec;
}
async function clickRefreshMatches(actor, page) {
  return await step(`refresh_matches_${actor}`, actor, page, () => q(page, "btn-matches").click(), "my_matches");
}
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }

async function fillProfile(page, p) {
  await q(page, "demo-url").fill(p.demo_url);
  await q(page, "category").selectOption(p.category);
  await q(page, "feedback-tags").selectOption(p.feedback_tags);
  await q(page, "skill-tags").selectOption(p.skill_tags);
  await q(page, "languages").selectOption(p.languages);
  await q(page, "timezone").selectOption(p.timezone_bucket);
  await q(page, "availability").selectOption(p.availability);
  await q(page, "contact").fill(p.contact);
  await q(page, "passphrase").fill(p.passphrase);
}

const profileA = {
  demo_url: "https://demo.example.invalid/controlled-triage", category: "support-agent",
  feedback_tags: ["tool-use", "latency"], skill_tags: ["security-review", "eval-design"],
  languages: ["en", "id"], timezone_bucket: "UTC+7", availability: ["weekdays", "evenings"],
  contact: "Synthetic Tester A <controlled-a@example.invalid>", passphrase: "synthetic-pass-a-2026",
};
const profileBNonMatch = {
  demo_url: "https://demo.example.invalid/tenant-research", category: "research-agent",
  feedback_tags: ["docs-clarity"], skill_tags: ["retrieval", "tool-use"],
  languages: ["en"], timezone_bucket: "UTC+8", availability: ["weekdays"],
  contact: "Synthetic Tester B <tenant-b@example.invalid>", passphrase: "synthetic-pass-b-2026",
};
const profileBMatch = {
  ...profileBNonMatch, category: "coding-agent",
  feedback_tags: ["security-review", "latency"], skill_tags: ["tool-use", "api-integration"],
};

async function agentAttempt(label, fn, memberDid, input) {
  try {
    const r = await invoke({ baseUrl: getNodeUrl(), apiKey: AGENT_KEY, request: { contract_id: CONTRACT, contract_version: VERSION, function_name: fn, pii_did: memberDid, input } });
    const rec = { label, function: fn, member_did: memberDid, allowed: true, result: r };
    ev.negatives.push(rec); console.log(JSON.stringify({ agent: label, allowed: true })); return rec;
  } catch (e) {
    const d = e instanceof InvokeError ? { name: e.name, message: e.message, status: e.status, reason: e.reason } : { message: String(e?.message || e) };
    const rec = { label, function: fn, member_did: memberDid, allowed: false, error: d };
    ev.negatives.push(rec); console.log(JSON.stringify({ agent: label, allowed: false, status: d.status, reason: d.reason }));
    return rec;
  }
}

try {
  // 1. Connect both identities in separate browser contexts.
  await connect(pageA, KEY_A);
  await connect(pageB, KEY_B);
  assert((await q(pageA, "did").textContent()) === CONTROLLED_DID, "controlled DID");
  assert((await q(pageB, "did").textContent()) === TENANT_DID, "tenant DID");
  assert((await q(pageA, "version").textContent()) === VERSION, "version 0.2.0");
  ev.balances.start = { controlled: await bal(pageA), tenant: await bal(pageB) };
  ev.steps.push({ label: "connect_auth_controlled", actor: "controlled", ok: true, event: { fn: "connect", ok: true, data: { did: CONTROLLED_DID, version: VERSION } } });
  ev.steps.push({ label: "connect_auth_tenant", actor: "tenant", ok: true, event: { fn: "connect", ok: true, data: { did: TENANT_DID, version: VERSION } } });
  console.log("connected", JSON.stringify(ev.balances.start));

  // 2. Store profiles: A matching profile; B initially non-matching.
  await fillProfile(pageA, profileA);
  await step("store_profile_a", "controlled", pageA, () => q(pageA, "btn-store").click(), "store");
  await fillProfile(pageB, profileBNonMatch);
  await step("store_profile_b_nonmatch", "tenant", pageB, () => q(pageB, "btn-store").click(), "store");

  // 3. Directory + non-match + cooldown negative.
  await step("list_testers_a", "controlled", pageA, () => q(pageA, "btn-list").click(), "list_testers");
  const rowA = pageA.locator(`[data-testid="tester-row"][data-did="${TENANT_DID}"] .btn-check`);
  assert(await rowA.count() === 1, "tenant tester row visible to controlled");
  const nonMatch = await step("match_check_nonmatch", "controlled", pageA, () => rowA.click(), "match_check");
  const nmRes = nonMatch.event.data.result;
  ev.assertions.non_match_no_peer_data = nmRes.matched === false && Object.keys(nmRes).filter((k) => k.startsWith("peer_")).length === 0 && !JSON.stringify(nmRes).includes("demo.example.invalid");
  assert(ev.assertions.non_match_no_peer_data, "non-match returned peer data");
  const cooldown = await step("match_check_cooldown_negative", "controlled", pageA, () => rowA.click(), "match_check");
  assert(cooldown.ok === false && /cooldown/i.test(cooldown.event.data.error), "cooldown rejection");
  ev.assertions.cooldown_enforced = true;

  // 4. B updates to matching profile, then B checks A -> reciprocal match.
  await fillProfile(pageB, profileBMatch);
  await step("store_profile_b_match", "tenant", pageB, () => q(pageB, "btn-store").click(), "store");
  await step("list_testers_b", "tenant", pageB, () => q(pageB, "btn-list").click(), "list_testers");
  const rowB = pageB.locator(`[data-testid="tester-row"][data-did="${CONTROLLED_DID}"] .btn-check`);
  assert(await rowB.count() === 1, "controlled tester row visible to tenant");
  const matchStep = await step("match_check_reciprocal_match", "tenant", pageB, () => rowB.click(), "match_check");
  const matchRes = matchStep.event.data.result;
  assert(matchRes.matched === true && matchRes.match_id && matchRes.peer_contact_public_key, "reciprocal match with peer public key");
  const matchId = matchRes.match_id;
  const sid = matchId.replace(/[^a-zA-Z0-9]/g, "_");
  ev.match_id = matchId;
  ev.assertions.reciprocal_match = true;
  ev.assertions.peer_public_key_in_match_check = typeof matchRes.peer_contact_public_key === "string" && matchRes.peer_contact_public_key.includes('"kty":"EC"');

  // Both sides see match via my_matches, including peer public key.
  const mmA = await clickRefreshMatches("controlled", pageA);
  const mmB = await clickRefreshMatches("tenant", pageB);
  const matchA = mmA.event.data.matches.find((m) => m.match_id === matchId);
  const matchB = mmB.event.data.matches.find((m) => m.match_id === matchId);
  assert(matchA && matchB, "both see match");
  assert(matchA.peer_contact_public_key && matchB.peer_contact_public_key, "both see peer public key in my_matches");
  ev.assertions.peer_public_key_in_my_matches = true;

  // 5. Agent grant gate: no grant -> denied.
  const agentBefore = await agentAttempt("agent_match_check_no_grant", "match_check", TENANT_DID, { candidate_did: CONTROLLED_DID });
  assert(agentBefore.allowed === false, "agent denied before grant");

  // Grant exactly match_check for 7 days via UI.
  const grantStep = await step("grant_agent_match_check_7d", "tenant", pageB, () => q(pageB, "btn-grant").click(), "grant");
  assert(grantStep.ok === true, "grant ok");
  const g = grantStep.event.data.grant;
  assert(g.function === "match_check" && g.grantee === AGENT_DID && g.contract_id === CONTRACT, "grant exact target");
  assert((g.window.valid_until_secs - g.window.valid_from_secs) === 7 * 86400, "grant 7-day window");
  assert(Array.isArray(g.scopes) && g.scopes.length === 0 && Array.isArray(g.allowed_hosts) && g.allowed_hosts.length === 0, "no extra scopes/hosts");
  const gsAfterGrant = JSON.parse(await q(pageB, "grant-status").textContent());
  ev.grant_status_after_grant = gsAfterGrant;
  assert(gsAfterGrant.has_match_check_grant === true && gsAfterGrant.grants.length === 1 && gsAfterGrant.grants[0].function === "match_check", "grant status exactly match_check");
  ev.assertions.grant_exactly_match_check_7d = true;

  // With grant, agent may be blocked by no credits/cooldown; record exact result. Store is not granted.
  ev.negatives.push(await agentAttempt("agent_match_check_with_grant_no_topup", "match_check", TENANT_DID, { candidate_did: CONTROLLED_DID }));
  const agentStore = await agentAttempt("agent_store_not_granted", "store", TENANT_DID, {});
  assert(agentStore.allowed === false, "agent cannot call store");
  ev.assertions.agent_store_denied = true;

  // Revoke via UI, then agent match_check must be denied again.
  const revokeStep = await step("revoke_agent_grant", "tenant", pageB, () => q(pageB, "btn-revoke").click(), "revoke");
  assert(revokeStep.ok === true, "revoke ok");
  const gsAfterRevoke = JSON.parse(await q(pageB, "grant-status").textContent());
  ev.grant_status_after_revoke = gsAfterRevoke;
  assert(gsAfterRevoke.has_match_check_grant === false && gsAfterRevoke.grants.length === 0, "grant removed");
  const agentAfter = await agentAttempt("agent_match_check_after_revoke", "match_check", TENANT_DID, { candidate_did: CONTROLLED_DID });
  assert(agentAfter.allowed === false, "agent denied after revoke");
  ev.assertions.revoke_denies_agent = true;

  // 6. Match flow: pre-consent reveal unavailable; one-sided share rejected.
  const preReveal = await step("reveal_before_consent_negative", "controlled", pageA, () => pageA.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="reveal"]`).click(), "get_share");
  assert(preReveal.event.data.result.available === false, "reveal unavailable before consent");
  ev.assertions.reveal_blocked_before_consent = true;

  // One-sided consent + one-sided share rejected + one-sided attest not completed.
  const consentA = await step("consent_a_one_sided", "controlled", pageA, () => pageA.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="consent"]`).click(), "consent");
  assert(consentA.event.data.result.you_consented === true && consentA.event.data.result.both_consented === false, "one-sided consent not both");
  await clickRefreshMatches("tenant", pageB); // ensure B card rendered
  const shareOneSided = await step("share_b_before_mutual_consent_negative", "tenant", pageB, () => pageB.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="share"]`).click(), "share_contact");
  assert(shareOneSided.ok === false && /both parties must explicitly consent/i.test(shareOneSided.event.data.error), "one-sided share rejected");
  ev.assertions.share_requires_mutual_consent = true;

  const attestA1 = await step("attest_a_one_sided", "controlled", pageA, () => pageA.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="attest"]`).click(), "attest");
  assert(attestA1.event.data.result.completed === false && attestA1.event.data.result.attestations === 1 && attestA1.event.data.result.completed_at === 0, "one-sided attest not complete");
  const attestA2 = await step("attest_a_duplicate_idempotent", "controlled", pageA, () => pageA.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="attest"]`).click(), "attest");
  assert(attestA2.event.data.result.completed === false && attestA2.event.data.result.attestations === 1 && attestA2.event.data.result.completed_at === 0, "duplicate one-sided attest idempotent");
  ev.assertions.attest_requires_two_parties_and_idempotent = true;

  // Second consent -> both consented. Share/reveal both directions.
  const consentB = await step("consent_b_second", "tenant", pageB, () => pageB.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="consent"]`).click(), "consent");
  assert(consentB.event.data.result.both_consented === true, "both consented");
  await clickRefreshMatches("tenant", pageB);

  const shareB = await step("share_b_encrypted_contact_for_a", "tenant", pageB, () => pageB.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="share"]`).click(), "share_contact");
  assert(shareB.ok === true && shareB.event.data.ciphertext_prefix.startsWith("v1."), "B share ok");
  await clickRefreshMatches("controlled", pageA);
  const revealA = await step("reveal_a_peer_contact_b", "controlled", pageA, () => pageA.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="reveal"]`).click(), "get_share");
  assert(revealA.event.data.result.available === true && revealA.event.data.result.ciphertext.startsWith("v1."), "A got B ciphertext");
  const revealedA = await pageA.locator(`[data-testid="revealed-${sid}"]`).textContent();
  ev.assertions.reveal_a = revealedA;
  assert(revealedA === "Revealed peer contact: Synthetic Tester B <tenant-b@example.invalid>", "A decrypted B contact");
  const ciphertextBtoA = revealA.event.data.result.ciphertext;

  const shareA = await step("share_a_encrypted_contact_for_b", "controlled", pageA, () => pageA.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="share"]`).click(), "share_contact");
  assert(shareA.ok === true && shareA.event.data.ciphertext_prefix.startsWith("v1."), "A share ok");
  await clickRefreshMatches("tenant", pageB);
  const revealB = await step("reveal_b_peer_contact_a", "tenant", pageB, () => pageB.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="reveal"]`).click(), "get_share");
  assert(revealB.event.data.result.available === true && revealB.event.data.result.ciphertext.startsWith("v1."), "B got A ciphertext");
  const revealedB = await pageB.locator(`[data-testid="revealed-${sid}"]`).textContent();
  ev.assertions.reveal_b = revealedB;
  assert(revealedB === "Revealed peer contact: Synthetic Tester A <controlled-a@example.invalid>", "B decrypted A contact");
  const ciphertextAtoB = revealB.event.data.result.ciphertext;

  // B attests -> completed; duplicate attest idempotent.
  const attestB = await step("attest_b_completes", "tenant", pageB, () => pageB.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="attest"]`).click(), "attest");
  const completedAt = attestB.event.data.result.completed_at;
  assert(attestB.event.data.result.completed === true && attestB.event.data.result.attestations === 2 && completedAt > 0, "two-party completion");
  const attestB2 = await step("attest_b_duplicate_after_completion", "tenant", pageB, () => pageB.locator(`[data-testid="match-card"][data-match-id="${matchId}"] button[data-action="attest"]`).click(), "attest");
  assert(attestB2.event.data.result.completed === true && attestB2.event.data.result.attestations === 2 && attestB2.event.data.result.completed_at === completedAt, "duplicate attest preserves completion time");
  ev.assertions.two_party_attest_completed_at = completedAt;
  ev.assertions.duplicate_attest_idempotent = true;
  const mmAEnd = await clickRefreshMatches("controlled", pageA);
  const finalMatchA = mmAEnd.event.data.matches.find((m) => m.match_id === matchId);
  assert(finalMatchA.completed === true && finalMatchA.you_attested === true && finalMatchA.peer_attested === true, "A sees completed match");
  ev.assertions.a_sees_completed = true;

  ev.balances.browser_end = { controlled: await bal(pageA), tenant: await bal(pageB) };

  // 7. Owner entryGet reads: owner (tenant) sees ciphertext only, never plaintext.
  setEnvironment("testnet");
  const nodeWasm = await loadWasmComponent();
  const nAddr = eth_get_address(KEY_B);
  const nClient = new T3nClient({ trustAnchor: await resolveTrustAnchor("testnet"), wasmComponent: nodeWasm, handlers: { EthSign: metamask_sign(nAddr, undefined, KEY_B) } });
  await nClient.handshake();
  const nDid = await nClient.authenticate(createEthAuthInput(nAddr));
  const nBefore = Number((await nClient.getBalance()).available);
  const tenant = new TenantClient({ t3n: nClient, baseUrl: getNodeUrl(), tenantDid: nDid.value });
  const tenantHex = TENANT_DID.slice("did:t3n:".length);
  const controlledHex = CONTROLLED_DID.slice("did:t3n:".length);
  const pKey = `p:${controlledHex}`;
  const shareKeyBtoA = `s:${controlledHex}:${matchId}`;
  const shareKeyAtoB = `s:${tenantHex}:${matchId}`;
  const profileRaw = await tenant.maps.entryGet("tester_v1", pKey);
  const shareRawBtoA = await tenant.maps.entryGet("tester_v1", shareKeyBtoA);
  const shareRawAtoB = await tenant.maps.entryGet("tester_v1", shareKeyAtoB);
  const nAfter = Number((await nClient.getBalance()).available);
  const prof = JSON.parse(profileRaw);
  ev.owner_read = {
    actor: "tenant owner via TenantClient.maps.entryGet",
    browser_tenant_end_base: ev.balances.browser_end.tenant,
    node_after_auth_base: nBefore,
    node_after_reads_base: nAfter,
    auth_delta_base: nBefore - ev.balances.browser_end.tenant,
    reads_delta_base: nAfter - nBefore,
    profile: {
      map: "tester_v1", key: pKey,
      top_level_keys: Object.keys(prof),
      profile_keys: Object.keys(prof.profile),
      contact_ciphertext_prefix: String(prof.profile.contact_ciphertext).slice(0, 12),
      contact_ciphertext_length: String(prof.profile.contact_ciphertext).length,
      contains_plaintext_contact: String(profileRaw).includes("controlled-a@example.invalid"),
      contact_public_key_present: typeof prof.profile.contact_public_key === "string" && prof.profile.contact_public_key.includes('"kty":"EC"'),
    },
    share_b_to_a: {
      map: "tester_v1", key: shareKeyBtoA,
      value_prefix: String(shareRawBtoA).slice(0, 12),
      value_length: String(shareRawBtoA).length,
      starts_with_v1: String(shareRawBtoA).startsWith("v1."),
      contains_plaintext_contact: String(shareRawBtoA).includes("tenant-b@example.invalid"),
      equals_a_get_share_ciphertext: shareRawBtoA === ciphertextBtoA,
    },
    share_a_to_b: {
      map: "tester_v1", key: shareKeyAtoB,
      value_prefix: String(shareRawAtoB).slice(0, 12),
      value_length: String(shareRawAtoB).length,
      starts_with_v1: String(shareRawAtoB).startsWith("v1."),
      contains_plaintext_contact: String(shareRawAtoB).includes("controlled-a@example.invalid"),
      equals_b_get_share_ciphertext: shareRawAtoB === ciphertextAtoB,
    },
  };
  assert(ev.owner_read.profile.contains_plaintext_contact === false && ev.owner_read.share_b_to_a.contains_plaintext_contact === false && ev.owner_read.share_a_to_b.contains_plaintext_contact === false, "owner read has no plaintext");
  assert(ev.owner_read.share_b_to_a.starts_with_v1 && ev.owner_read.share_b_to_a.equals_a_get_share_ciphertext, "owner sees same ciphertext as recipient");
  ev.assertions.owner_entryGet_ciphertext_only = true;

  // 8. Controlled separation in public dashboard data (external zeros, controlled separate).
  const dash = await (await fetch(BASE + "/dashboard.json", { cache: "no-store" })).json().catch(() => null);
  ev.dashboard_before_final = dash;
  if (dash) {
    ev.assertions.dashboard_external_zero = dash.traction.external_verified_matches === 0 && dash.traction.external_completed_attestations === 0 && dash.traction.external_active_agent_grants === 0;
    ev.assertions.dashboard_controlled_separate = dash.internal_controlled?.excluded_from_traction === true && dash.internal_controlled?.did === CONTROLLED_DID;
  }
} catch (e) {
  ev.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 400));
} finally {
  ev.stamp_end = new Date().toISOString();
  await browser.close();
  await mkdir("evidence", { recursive: true });
  await writeFile("evidence/ui-e2e.json", JSON.stringify(ev, null, 2));
  console.log(JSON.stringify({ written: "evidence/ui-e2e.json", fatal: ev.fatal || null, steps: ev.steps.length, negatives: ev.negatives.length, assertions: Object.keys(ev.assertions).length }));
  if (ev.fatal) process.exit(1);
}
