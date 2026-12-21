// Step 5 — the EXISTING agent calls `check` with pii_did = second identity's DID,
// then we read back the org activity log for that row.
// Docs: https://docs.terminal3.io/developers/adk/get-started/member-delegation.md
//       https://docs.terminal3.io/developers/adk/tips/get-activity-log.md
import { getContractVersion, getNodeUrl, invoke, InvokeError } from "@terminal3/t3n-sdk";
import { makeClient, stamp, err, AGENT_DID, CONTRACT_NAME } from "./lib.ts";

const SECOND_DID = process.env.SPIKE_SECOND_DID;
if (!SECOND_DID) {
  console.error("set SPIKE_SECOND_DID to the second identity's DID (copied from step 01 output)");
  process.exit(2);
}

const contractName = CONTRACT_NAME;
const contractVersion = await getContractVersion(getNodeUrl(), contractName);
const { client } = await makeClient();

console.log("stamp:", stamp());
console.log("agent_did:", AGENT_DID);
console.log("pii_did (second):", SECOND_DID);
const sinceMs = Date.now();

let ok = false;
try {
  const result = await invoke({
    baseUrl: getNodeUrl(),
    apiKey: process.env.AGENT_API_KEY!,
    request: {
      contract_id: contractName,
      contract_version: contractVersion,
      function_name: "check",
      pii_did: SECOND_DID,
      input: {
        rules: {
          min_age: 18,
          residency_in: ["GB"],
          kyc_verified: true,
          id_not_expired: true,
          min_monthly_income_cents: 0,
          account_open_min_months: 0,
        },
      },
    },
  });
  ok = true;
  console.log("check_ok: true");
  console.log("check_result:", JSON.stringify(result));
} catch (e) {
  console.log("check_ok: false");
  console.log("check_error:", JSON.stringify(e instanceof InvokeError ? { message: e.message, status: e.status, reason: e.reason } : err(e)));
}

// Activity-log evidence: newest rows since this call started, filtered by contract+function.
const page = await client.getActivityLog({ limit: 20, contract: contractName, function: "check", from_ms: sinceMs });
for (const e of page.entries) {
  console.log("activity:", JSON.stringify({
    seq_no: e.seq_no,
    hash: e.hash,
    timestamp_ms: e.timestamp_ms,
    iso: new Date(e.timestamp_ms).toISOString(),
    caller_type: e.caller_type,
    actor: e.actor,
    on_behalf_of: e.on_behalf_of,
    contract: e.contract,
    function: e.function,
    outcome: e.outcome,
    custom: (e as any).custom,
  }));
}
process.exit(ok ? 0 : 1);
