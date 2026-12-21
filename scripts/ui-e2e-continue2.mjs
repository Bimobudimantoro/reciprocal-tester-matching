// Final leg of the browser e2e: fresh browser contexts must re-store profiles
// so each context holds its own non-extractable contact private key in
// IndexedDB (the earlier contexts were closed). Both parties already consented
// and A already attested. This script re-stores profiles, re-shares B->A to the
// new A public key, reveals both directions, completes two-party attestation,
// and performs owner entryGet ciphertext-only reads. Writes
// evidence/ui-e2e-continue2.json. No keys are printed or written.
import { writeFile, mkdir } from "fs/promises";

const PW = process.env.PLAYWRIGHT_MODULE || "/tmp/opencode/browser-test/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const {
  T3nClient, setEnvironment, loadWasmComponent, resolveTrustAnchor,
  eth_get_address, metamask_sign, createEthAuthInput, TenantClient, getNodeUrl,
} = await import("@terminal3/t3n-sdk");

const BASE = process.env.E2E_BASE || "http://127.0.0.1:8787";
const TENANT_DID = "did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77";
const CONTROLLED_DID = "did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1";
const CONTRACT = `z:${TENANT_DID.slice("did:t3n:".length)}:tester`;
const VERSION = "0.2.0";
const MATCH_ID = "761ddd841b74b45e4d44cb31bf470e813b604f77:aa707872b96791270e4fbf24aa7f7445a9dcebd1";
const KEY_A = process.env.T3N_API_KEY_SPIKE;
const KEY_B = process.env.T3N_API_KEY;
if (!KEY_A || !KEY_B) throw new Error("missing required env keys (values not shown)");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ev = {
  stamp_start: new Date().toISOString(), base_url: BASE, contract: CONTRACT, contract_version: VERSION, match_id: MATCH_ID,
  identities: { a_controlled: { did: CONTROLLED_DID, role: "controlled_excluded_from_traction" }, b_tenant: { did: TENANT_DID, role: "tenant_internal_excluded_from_traction" } },
  balances: {}, steps: [], assertions: {}, owner_read: {}, console_errors: [],
};
const browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome", args: ["--no-sandbox"] });
const ctxA = await browser.newContext();
const ctxB = await browser.newContext();
const pageA = await ctxA.newPage();
const pageB = await ctxB.newPage();
for (const [name, page] of [["A", pageA], ["B", pageB]]) {
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|404 \(Not Found\)/.test(m.text())) ev.console_errors.push({ page: name, text: m.text().slice(0, 200) }); });
  page.on("pageerror", (e) => ev.console_errors.push({ page: name, text: "pageerror: " + String(e).slice(0, 200) }));
}
const q = (page, testid) => page.locator(`[data-testid="${testid}"]`);
async function waitIdle(page) {
  await page.waitForFunction(() => { const b = document.querySelector('[data-testid="btn-matches"]'); return b && !b.disabled; }, null, { timeout: 180000 });
  await page.waitForTimeout(100);
}
async function bal(page) {
  const t = await q(page, "balance").textContent();
  const m = String(t).match(/\((\d+) base units\)/);
  if (!m) throw new Error("balance not readable");
  return Number(m[1]);
}
async function evCount(page) { return await page.evaluate(() => (window.__appEvents || []).length); }
async function waitNewEvent(page, fn, before) {
  await page.waitForFunction(({ fn, before }) => (window.__appEvents || []).slice(before).some((e) => e.fn === fn), { fn, before }, { timeout: 180000 });
}
async function eventSince(page, fn, before) {
  return await page.evaluate(({ fn, before }) => { const arr = (window.__appEvents || []).slice(before).filter((e) => e.fn === fn); return arr.length ? arr[arr.length - 1] : null; }, { fn, before });
}
async function connect(page, key) {
  await page.goto(BASE + "/", { waitUntil: "load" });
  await q(page, "key-input").fill(key);
  await q(page, "btn-connect").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="auth-status"]')?.textContent?.includes("Connected as"), null, { timeout: 120000 });
  await waitIdle(page);
}
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }
async function step(label, actor, page, clickFn, eventName, { retryRateLimit = true, pauseMs = 15000 } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await waitIdle(page);
    const before = await bal(page);
    const c0 = await evCount(page);
    await clickFn();
    await waitNewEvent(page, eventName, c0);
    await waitIdle(page);
    const after = await bal(page);
    const e = await eventSince(page, eventName, c0);
    const rec = { label, actor, before_base: before, after_base: after, delta_base: after - before, ok: e?.ok, event: e };
    if (!e?.ok && retryRateLimit && /rate limit|429/i.test(String(e?.data?.error || ""))) {
      console.log(JSON.stringify({ step: label, rate_limited_attempt: attempt + 1, waiting_ms: 65000 }));
      await sleep(65000);
      continue;
    }
    ev.steps.push(rec);
    console.log(JSON.stringify({ step: label, actor, ok: rec.ok, delta_base: rec.delta_base }));
    if (pauseMs) await sleep(pauseMs);
    return rec;
  }
  throw new Error("rate limit retries exhausted for " + label);
}
async function refreshMatches(actor, page) {
  return await step(`refresh_matches_${actor}`, actor, page, () => q(page, "btn-matches").click(), "my_matches", { pauseMs: 2000 });
}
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
const profileB = {
  demo_url: "https://demo.example.invalid/tenant-research", category: "coding-agent",
  feedback_tags: ["security-review", "latency"], skill_tags: ["tool-use", "api-integration"],
  languages: ["en"], timezone_bucket: "UTC+8", availability: ["weekdays"],
  contact: "Synthetic Tester B <tenant-b@example.invalid>", passphrase: "synthetic-pass-b-2026",
};
const cardBtn = (page, action) => page.locator(`[data-testid="match-card"][data-match-id="${MATCH_ID}"] button[data-action="${action}"]`);

try {
  console.log("waiting 20s before connect to stay under fuel_per_minute");
  await sleep(20000);
  await connect(pageA, KEY_A);
  await connect(pageB, KEY_B);
  assert((await q(pageA, "did").textContent()) === CONTROLLED_DID, "controlled DID");
  assert((await q(pageB, "did").textContent()) === TENANT_DID, "tenant DID");
  ev.balances.continue2_start = { controlled: await bal(pageA), tenant: await bal(pageB) };
  console.log("connected", JSON.stringify(ev.balances.continue2_start));

  // Re-store profiles in these fresh contexts: new non-extractable key pairs live in each context's IndexedDB.
  await fillProfile(pageA, profileA);
  await step("restore_profile_a_new_browser_key", "controlled", pageA, () => q(pageA, "btn-store").click(), "store");
  await fillProfile(pageB, profileB);
  await step("restore_profile_b_new_browser_key", "tenant", pageB, () => q(pageB, "btn-store").click(), "store");
  await refreshMatches("controlled", pageA);
  await refreshMatches("tenant", pageB);
  assert(await pageA.locator(`[data-testid="match-card"][data-match-id="${MATCH_ID}"]`).count() === 1, "A match card");
  assert(await pageB.locator(`[data-testid="match-card"][data-match-id="${MATCH_ID}"]`).count() === 1, "B match card");

  // Both already consented; B shares to A's refreshed public key, A decrypts locally.
  const shareB = await step("share_b_encrypted_contact_for_a", "tenant", pageB, () => cardBtn(pageB, "share").click(), "share_contact");
  assert(shareB.ok === true && shareB.event.data.ciphertext_prefix.startsWith("v1."), "B share ok");
  const revealA = await step("reveal_a_peer_contact_b", "controlled", pageA, () => cardBtn(pageA, "reveal").click(), "get_share");
  assert(revealA.event.data.result.available === true && revealA.event.data.result.ciphertext.startsWith("v1."), "A got B ciphertext");
  const sid = MATCH_ID.replace(/[^a-zA-Z0-9]/g, "_");
  const revealedA = await pageA.locator(`[data-testid="revealed-${sid}"]`).textContent();
  ev.assertions.reveal_a = revealedA;
  assert(revealedA === "Revealed peer contact: Synthetic Tester B <tenant-b@example.invalid>", "A decrypted B contact");
  const ciphertextBtoA = revealA.event.data.result.ciphertext;

  const shareA = await step("share_a_encrypted_contact_for_b", "controlled", pageA, () => cardBtn(pageA, "share").click(), "share_contact");
  assert(shareA.ok === true && shareA.event.data.ciphertext_prefix.startsWith("v1."), "A share ok");
  await refreshMatches("tenant", pageB);
  const revealB = await step("reveal_b_peer_contact_a", "tenant", pageB, () => cardBtn(pageB, "reveal").click(), "get_share");
  assert(revealB.event.data.result.available === true && revealB.event.data.result.ciphertext.startsWith("v1."), "B got A ciphertext");
  const revealedB = await pageB.locator(`[data-testid="revealed-${sid}"]`).textContent();
  ev.assertions.reveal_b = revealedB;
  assert(revealedB === "Revealed peer contact: Synthetic Tester A <controlled-a@example.invalid>", "B decrypted A contact");
  const ciphertextAtoB = revealB.event.data.result.ciphertext;

  // A already attested in the prior leg; B's attestation completes once, duplicate is idempotent.
  const attestB = await step("attest_b_completes", "tenant", pageB, () => cardBtn(pageB, "attest").click(), "attest");
  const completedAt = attestB.event.data.result.completed_at;
  assert(attestB.event.data.result.completed === true && attestB.event.data.result.attestations === 2 && completedAt > 0, "two-party completion");
  const attestB2 = await step("attest_b_duplicate_after_completion", "tenant", pageB, () => cardBtn(pageB, "attest").click(), "attest");
  assert(attestB2.event.data.result.completed === true && attestB2.event.data.result.attestations === 2 && attestB2.event.data.result.completed_at === completedAt, "duplicate attest preserves completion time");
  ev.assertions.two_party_attest_completed_at = completedAt;
  ev.assertions.duplicate_attest_idempotent = true;
  const mmAEnd = await refreshMatches("controlled", pageA);
  const finalMatchA = mmAEnd.event.data.matches.find((m) => m.match_id === MATCH_ID);
  assert(finalMatchA.completed === true && finalMatchA.you_attested === true && finalMatchA.peer_attested === true, "A sees completed match");
  ev.assertions.a_sees_completed = true;
  ev.balances.browser_end = { controlled: await bal(pageA), tenant: await bal(pageB) };

  // Owner entryGet: tenant owner sees ciphertext only, never plaintext.
  console.log("waiting 30s before node owner reads");
  await sleep(30000);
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
  const shareKeyBtoA = `s:${controlledHex}:${MATCH_ID}`;
  const shareKeyAtoB = `s:${tenantHex}:${MATCH_ID}`;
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
} catch (e) {
  ev.fatal = String(e?.stack || e).slice(0, 1200);
  console.error("FATAL", String(e?.message || e).slice(0, 400));
} finally {
  ev.stamp_end = new Date().toISOString();
  await browser.close();
  await mkdir("evidence", { recursive: true });
  await writeFile("evidence/ui-e2e-continue2.json", JSON.stringify(ev, null, 2));
  console.log(JSON.stringify({ written: "evidence/ui-e2e-continue2.json", fatal: ev.fatal || null, steps: ev.steps.length, assertions: Object.keys(ev.assertions).length }));
  if (ev.fatal) process.exit(1);
}
