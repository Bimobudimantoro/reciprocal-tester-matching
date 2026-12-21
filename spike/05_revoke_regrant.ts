// Step 6 — revoke the second identity's grant, expect 403 before the contract runs,
// then re-grant the same single function and call again.
// Docs: https://docs.terminal3.io/developers/adk/get-started/member-delegation.md
//       https://docs.terminal3.io/developers/adk/tips/common-errors.md
import { getContractVersion, getNodeUrl, invoke, InvokeError } from "@terminal3/t3n-sdk";
import { makeClient, makeClientForKey, secondKey, stamp, balanceOf, err, AGENT_DID, CONTRACT_NAME } from "./lib.ts";

const SECOND_DID = process.env.SPIKE_SECOND_DID;
if (!SECOND_DID) {
  console.error("set SPIKE_SECOND_DID to the second identity's DID");
  process.exit(2);
}

const contractName = CONTRACT_NAME;
const contractVersion = await getContractVersion(getNodeUrl(), contractName);
const rules = {
  rules: {
    min_age: 18, residency_in: ["GB"], kyc_verified: true,
    id_not_expired: true, min_monthly_income_cents: 0, account_open_min_months: 0,
  },
};

async function check(tag: string) {
  const sinceMs = Date.now();
  try {
    const r = await invoke({
      baseUrl: getNodeUrl(),
      apiKey: process.env.AGENT_API_KEY!,
      request: {
        contract_id: contractName, contract_version: contractVersion,
        function_name: "check", pii_did: SECOND_DID, input: rules,
      },
    });
    console.log(`[${tag}] check_ok: true result:`, JSON.stringify(r));
    return { ok: true, sinceMs };
  } catch (e) {
    const d = e instanceof InvokeError ? { message: e.message, status: e.status, reason: e.reason } : err(e);
    console.log(`[${tag}] check_ok: false error:`, JSON.stringify(d));
    return { ok: false, sinceMs, error: d };
  }
}

async function logDenied(sinceMs: number) {
  const { client } = await makeClient();
  const page = await client.getActivityLog({ limit: 10, contract: contractName, function: "check", from_ms: sinceMs });
  for (const e of page.entries) {
    console.log("activity:", JSON.stringify({
      seq_no: e.seq_no, hash: e.hash, timestamp_ms: e.timestamp_ms,
      actor: e.actor, on_behalf_of: e.on_behalf_of, outcome: e.outcome, custom: (e as any).custom,
    }));
  }
}

// --- 1. revoke (surgical: this grantee only, whole delegatee edge) ---
const second = await makeClientForKey(secondKey());
const balBefore = await balanceOf(second.client);
console.log("=== REVOKE ===", stamp());
try {
  await second.client.removeMemberDelegationGrants([{ grantee: AGENT_DID }]);
  console.log("revoke_ok: true");
} catch (e) {
  console.log("revoke_ok: false", JSON.stringify(err(e)));
  process.exit(1);
}
const docAfterRevoke = await second.client.getMemberDelegation();
console.log("delegation_after_revoke:", JSON.stringify(docAfterRevoke));

// --- 2. agent call must be refused before the contract runs ---
const denied = await check("after-revoke");
await logDenied(denied.sinceMs);

// --- 3. re-grant the same single function ---
console.log("=== RE-GRANT ===", stamp());
const nowSecs = Math.floor(Date.now() / 1000);
try {
  await second.client.updateMemberDelegation({
    grantee: AGENT_DID, contract_id: contractName, version_req: contractVersion,
    function: "check", scopes: [], allowed_hosts: [],
    window: { valid_from_secs: nowSecs, valid_until_secs: nowSecs + 7 * 24 * 3600 },
  });
  console.log("regrant_ok: true");
} catch (e) {
  console.log("regrant_ok: false", JSON.stringify(err(e)));
  process.exit(1);
}

// --- 4. same call must succeed again ---
const okAgain = await check("after-regrant");
await logDenied(okAgain.sinceMs);

const balAfter = await balanceOf(second.client);
console.log("second_balance_before:", balBefore.base, "after:", balAfter.base, "delta:", balAfter.base - balBefore.base);
console.log("stamp_end:", stamp());
process.exit(denied.ok === false && okAgain.ok === true ? 0 : 1);
