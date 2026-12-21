// Step 1 — baseline snapshot BEFORE any second-identity operation.
import { makeClient, stamp, ORG_DID, AGENT_DID, CONTRACT_ID, balanceOf, activityCount, usageSnapshot } from "./lib.ts";

const { client, did } = await makeClient();
console.log("=== BASELINE SNAPSHOT ===");
console.log("stamp_utc_and_wib:", stamp());
console.log("tenant_did:", did);
console.log("org_did:", ORG_DID);
console.log("agent_did:", AGENT_DID);
console.log("contract_id:", CONTRACT_ID);
const b = await balanceOf(client);
console.log("tenant_balance_base_units:", b.base, "fmt:", b.fmt);
console.log("activity_count_total:", await activityCount(client));
console.log("usage:", JSON.stringify(await usageSnapshot(client), null, 2));
process.exit(0);
