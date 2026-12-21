// Diagnostic — dump spike activity rows from BOTH the tenant org log and the second identity's log.
import { makeClient, makeClientForKey, secondKey, stamp, balanceOf, err, CONTRACT_NAME, AGENT_DID } from "./lib.ts";

const sinceMs = Date.parse(process.env.SPIKE_SINCE ?? "2026-12-21T08:35:00Z");
const SECOND_DID = process.env.SPIKE_SECOND_DID!;

function row(e: any) {
  return {
    seq_no: e.seq_no, hash: e.hash, ts: new Date(e.timestamp_ms).toISOString(),
    caller_type: e.caller_type, actor: e.actor, on_behalf_of: e.on_behalf_of,
    org: e.org, contract: e.contract, function: e.function, outcome: e.outcome,
    custom: e.custom,
  };
}

console.log("=== TENANT ORG ACTIVITY LOG (since", new Date(sinceMs).toISOString(), ") ===");
const { client } = await makeClient();
const page = await client.getActivityLog({ limit: 200, from_ms: sinceMs });
for (const e of page.entries) console.log("T:", JSON.stringify(row(e)));

console.log("=== SECOND IDENTITY ACTIVITY LOG (all, since", new Date(sinceMs).toISOString(), ") ===");
const second = await makeClientForKey(secondKey());
console.log("stamp:", stamp(), "second_balance_base:", (await balanceOf(second.client)).base);
const p2 = await second.client.getActivityLog({ limit: 200 });
for (const e of p2.entries) console.log("S:", JSON.stringify(row(e)));
