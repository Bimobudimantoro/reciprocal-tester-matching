// Step 9 — SELF-CHECK: second identity calls `check` as a self-call (no agent, no pii_did).
// No grant change, no store, no top-up. Measures user-pays cost.
import { getContractVersion, getNodeUrl } from "@terminal3/t3n-sdk";
import { makeClientForKey, secondKey, stamp, balanceOf, err, CONTRACT_NAME } from "./lib.ts";

const contractName = CONTRACT_NAME;
const contractVersion = await getContractVersion(getNodeUrl(), contractName);
const { client, did } = await makeClientForKey(secondKey());

console.log("stamp:", stamp());
console.log("second_did:", did);
console.log("contract:", contractName, contractVersion);

const before = await balanceOf(client);
console.log("balance_before_base:", before.base, "fmt:", before.fmt);

const sinceMs = Date.now();
let ok = false;
try {
  const result = await client.executeAndDecode({
    contract_id: contractName,
    contract_version: contractVersion,
    function_name: "check",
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
  });
  ok = true;
  console.log("check_ok: true");
  console.log("check_result:", JSON.stringify(result));
} catch (e) {
  console.log("check_ok: false");
  console.log("check_error:", JSON.stringify(err(e)));
}

const after = await balanceOf(client);
console.log("balance_after_base:", after.base, "fmt:", after.fmt);
console.log("balance_delta_base:", after.base - before.base);
console.log("balance_delta_credits:", (after.base - before.base) / 1000000);

// Activity log for this call
const page = await client.getActivityLog({ limit: 5, from_ms: sinceMs });
for (const e of page.entries) {
  console.log("activity:", JSON.stringify({
    seq_no: e.seq_no,
    timestamp_ms: e.timestamp_ms,
    iso: new Date(e.timestamp_ms).toISOString(),
    caller_type: e.caller_type,
    actor: e.actor,
    on_behalf_of: e.on_behalf_of,
    contract: e.contract,
    function: e.function,
    outcome: e.outcome,
  }));
}
console.log("stamp_end:", stamp());
process.exit(ok ? 0 : 1);
