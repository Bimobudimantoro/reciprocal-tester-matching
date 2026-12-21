// End-to-end product proof on testnet using two existing identities:
// A = controlled DID (excluded from traction), B = tenant DID (internal/excluded).
// No new org/agent, no fundAgent, no top-up. Tenant ops recorded before/after.
import { writeFile, mkdir } from "fs/promises";
import { getContractVersion, getNodeUrl, invoke, InvokeError, TenantClient } from "@terminal3/t3n-sdk";
import { makeClient, makeClientForKey, secondKey, stamp, balanceOf, err, AGENT_DID, ORG_DID } from "../spike/lib.ts";
import { encryptOwnContact, decryptOwnContact, generateContactKeyPair, publicJwkString, encryptContactForRecipient, decryptSharedContact } from "../src/shared/crypto.js";

const TENANT_DID = "did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77";
const CONTROLLED_DID = "did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1";
const CONTRACT = `z:${TENANT_DID.slice(8)}:tester`;
const VERSION = await getContractVersion(getNodeUrl(), CONTRACT);
const AGENT_API_KEY = process.env.AGENT_API_KEY!;

const ev: any = { stamp_start: stamp(), contract: CONTRACT, version: VERSION, steps: [], negatives: [], owner_read: {}, dkg: {} };
const a = await makeClientForKey(secondKey());
const b = await makeClient();
if (a.did !== CONTROLLED_DID) throw new Error("unexpected controlled DID: " + a.did);
if (b.did !== TENANT_DID) throw new Error("unexpected tenant DID: " + b.did);
ev.identities = { a: { did: a.did, role: "controlled_excluded" }, b: { did: b.did, role: "tenant_internal_excluded" } };
ev.tenant_balance_start = (await balanceOf(b.client)).base;
ev.controlled_balance_start = (await balanceOf(a.client)).base;

async function call(client: any, fn: string, input: any) {
  return await client.executeAndDecode({ contract_id: CONTRACT, contract_version: VERSION, function_name: fn, input });
}
async function op(label: string, who: { client: any; did: string }, fn: () => Promise<any>) {
  const before = await balanceOf(who.client);
  let res: any, error: any;
  try { res = await fn(); } catch (e) { error = err(e); }
  const after = await balanceOf(who.client);
  const rec = { label, did: who.did, before_base: before.base, after_base: after.base, delta_base: after.base - before.base, result: res, error };
  ev.steps.push(rec);
  console.log(JSON.stringify({ label, delta_credits: rec.delta_base / 1e6, ok: !error, error: error?.message?.slice(0, 160) }));
  return rec;
}
async function agentAttempt(label: string, memberDid: string, candidateDid: string) {
  try {
    const r = await invoke({ baseUrl: getNodeUrl(), apiKey: AGENT_API_KEY, request: { contract_id: CONTRACT, contract_version: VERSION, function_name: "match_check", pii_did: memberDid, input: { candidate_did: candidateDid } } });
    const rec = { label, allowed: true, result: r };
    ev.negatives.push(rec); console.log("AGENT", JSON.stringify(rec)); return rec;
  } catch (e) {
    const d = e instanceof InvokeError ? { message: e.message, status: e.status, reason: e.reason } : err(e);
    const rec = { label, allowed: false, error: d };
    ev.negatives.push(rec); console.log("AGENT", JSON.stringify(rec)); return rec;
  }
}
async function agentGrantView(who: { client: any }) {
  const doc: any = await who.client.getMemberDelegation();
  const grants = (doc.grants ?? doc.member_delegation?.grants ?? []).filter((g: any) => g.contract_id === CONTRACT || g.contract === CONTRACT);
  return { raw_keys: Object.keys(doc), matching_contract_grants: grants };
}

const contactA = "Synthetic Tester A <controlled-a@example.invalid>";
const contactB = "Synthetic Tester B <tenant-b@example.invalid>";
const passA = "synthetic-pass-a-2026";
const passB = "synthetic-pass-b-2026";
const kpA = await generateContactKeyPair(true);
const kpB = await generateContactKeyPair(true);
const pubA = publicJwkString(kpA.publicJwk);
const pubB = publicJwkString(kpB.publicJwk);
const encA = await encryptOwnContact(contactA, passA);
const encB = await encryptOwnContact(contactB, passB);

const profileA = {
  schema: "tester.v1", demo_url: "https://demo.example.invalid/controlled-triage",
  category: "support-agent", feedback_tags: ["tool-use", "latency"], skill_tags: ["security-review", "eval-design"],
  languages: ["en", "id"], timezone_bucket: "UTC+7", availability: ["weekdays", "evenings"],
  contact_ciphertext: encA, contact_public_key: pubA,
};
const profileBNonMatch = {
  schema: "tester.v1", demo_url: "https://demo.example.invalid/tenant-research",
  category: "research-agent", feedback_tags: ["docs-clarity"], skill_tags: ["retrieval", "tool-use"],
  languages: ["en"], timezone_bucket: "UTC+8", availability: ["weekdays"],
  contact_ciphertext: encB, contact_public_key: pubB,
};
const profileBMatch = {
  ...profileBNonMatch, category: "coding-agent",
  feedback_tags: ["security-review", "latency"], skill_tags: ["tool-use", "api-integration"],
};
